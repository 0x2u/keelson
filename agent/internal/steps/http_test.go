package steps

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
)

type seenHTTP struct {
	method, path, query, auth, ctype, body, custom string
}

func httpServer(t *testing.T, status int, body string) (*httptest.Server, func() []seenHTTP) {
	t.Helper()
	var mu sync.Mutex
	var seen []seenHTTP
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		seen = append(seen, seenHTTP{r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Get("Authorization"), r.Header.Get("Content-Type"), string(b), r.Header.Get("X-Custom")})
		mu.Unlock()
		w.WriteHeader(status)
		io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	return srv, func() []seenHTTP { mu.Lock(); defer mu.Unlock(); return append([]seenHTTP(nil), seen...) }
}

func httpStep(a model.HTTPAction) model.Step {
	return model.Step{Name: "call", Action: model.Action{HTTP: &a}}
}

func TestAnHTTPStepCallsWithTheMethodHeadersBodyAndBearer(t *testing.T) {
	srv, seen := httpServer(t, 201, "created\nid=7")
	r := newRunner(t, Deps{Engine: &fakeEngine{}})

	// GET, no body, 2xx.
	if out, err := run(t, r, request(httpStep(model.HTTPAction{URL: srv.URL + "/ping?x=1"}))); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	req := request(httpStep(model.HTTPAction{
		URL: srv.URL + "/deploy", Method: "post", Headers: map[string]string{"Content-Type": "application/json", "X-Custom": "yes"},
		Body: `{"a":1}`, Bearer: &model.Bearer{Secret: "HOOK_TOKEN"},
	}))
	req.Env = map[string]string{"HOOK_TOKEN": "tok-abcdef-123456"}
	out, err := run(t, r, req)
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	got := seen()
	if len(got) != 2 || got[0] != (seenHTTP{method: "GET", path: "/ping", query: "x=1"}) {
		t.Fatalf("seen %+v", got)
	}
	if got[1] != (seenHTTP{"POST", "/deploy", "", "Bearer tok-abcdef-123456", "application/json", `{"a":1}`, "yes"}) {
		t.Errorf("seen %+v", got[1])
	}
	mustContain(t, out, "POST "+srv.URL+"/deploy", "created", "id=7", "HTTP 201")
	mustNotContain(t, out, "tok-abcdef-123456")

	// The From+Env form of the bearer is read from its Env name.
	req = request(httpStep(model.HTTPAction{URL: srv.URL, Bearer: &model.Bearer{From: "api", Env: "API_KEY"}}))
	req.Env = map[string]string{"API_KEY": "key-0123456789"}
	if _, err := run(t, r, req); err != nil {
		t.Fatal(err)
	}
	if got := seen(); got[2].auth != "Bearer key-0123456789" {
		t.Errorf("auth %q", got[2].auth)
	}
}

func TestAnHTTPStepFailsOnAnUnexpectedStatusWithoutTheBodyInTheError(t *testing.T) {
	srv, _ := httpServer(t, 500, "stack trace with password hunter2-secret")
	r := newRunner(t, Deps{Engine: &fakeEngine{}})
	out, err := run(t, r, request(httpStep(model.HTTPAction{URL: srv.URL})))
	if err == nil || err.Error() != "HTTP 500" {
		t.Fatalf("got %v", err)
	}
	mustContain(t, out, "stack trace")

	// expect_status replaces the 2xx default.
	if _, err := run(t, r, request(httpStep(model.HTTPAction{URL: srv.URL, ExpectStatus: []int{200, 500}}))); err != nil {
		t.Errorf("500 was expected: %v", err)
	}
	if _, err := run(t, r, request(httpStep(model.HTTPAction{URL: srv.URL, ExpectStatus: []int{204}}))); err == nil {
		t.Error("500 is not 204")
	}
	ok, _ := httpServer(t, 204, "")
	if _, err := run(t, r, request(httpStep(model.HTTPAction{URL: ok.URL, ExpectStatus: []int{200}}))); err == nil || err.Error() != "HTTP 204" {
		t.Errorf("a 2xx that is not expected fails: %v", err)
	}
}

func TestAnHTTPStepNeverPutsTheQueryOrASecretInWhatItSays(t *testing.T) {
	const secret = "tok-abcdef-123456"
	srv, _ := httpServer(t, 200, "echo "+secret)
	r := newRunner(t, Deps{Engine: &fakeEngine{}})
	req := request(httpStep(model.HTTPAction{URL: srv.URL + "/p?key=" + secret, Bearer: &model.Bearer{Secret: "T"}}))
	req.Env = map[string]string{"T": secret}
	out, err := run(t, r, req)
	if err != nil {
		t.Fatal(err)
	}
	mustNotContain(t, out, secret, "key=")

	// A refused connection: the error has the target without its query or credentials.
	srv.Close()
	req = request(httpStep(model.HTTPAction{URL: strings.Replace(srv.URL, "http://", "http://user:pass@", 1) + "/p?key=" + secret}))
	out, err = run(t, r, req)
	if err == nil {
		t.Fatal("a closed port fails")
	}
	for _, s := range []string{err.Error(), out} {
		mustNotContain(t, s, secret, "key=", "pass")
	}
	mustContain(t, err.Error(), "GET http://")
}

func TestAnHTTPStepNeedsItsBearerToken(t *testing.T) {
	srv, seen := httpServer(t, 200, "")
	r := newRunner(t, Deps{Engine: &fakeEngine{}})
	_, err := run(t, r, request(httpStep(model.HTTPAction{URL: srv.URL, Bearer: &model.Bearer{Secret: "MISSING"}})))
	if err == nil || !strings.Contains(err.Error(), "bearer token MISSING is not set") || len(seen()) != 0 {
		t.Errorf("got %v, %d calls", err, len(seen()))
	}
}

func TestAnHTTPStepIsRetriedAndHonoursItsTimeout(t *testing.T) {
	var mu sync.Mutex
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls++
		n := calls
		mu.Unlock()
		if n == 1 {
			w.WriteHeader(503)
		}
	}))
	defer srv.Close()
	st := httpStep(model.HTTPAction{URL: srv.URL})
	st.Retry = &model.Retry{Attempts: 2}
	out, err := run(t, newRunner(t, Deps{Engine: &fakeEngine{}}), request(st))
	if err != nil || calls != 2 {
		t.Fatalf("%v after %d calls\n%s", err, calls, out)
	}
	mustContain(t, out, "attempt 1 of 2 failed: HTTP 503")

	hang := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { <-hang }))
	defer slow.Close()
	defer close(hang)
	st = httpStep(model.HTTPAction{URL: slow.URL})
	st.Timeout = dur(50e6)
	if _, err := run(t, newRunner(t, Deps{Engine: &fakeEngine{}}), request(st)); err == nil || err.Error() != "timed out after 50ms" {
		t.Errorf("got %v", err)
	}
}
