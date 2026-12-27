package api

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/pastlogs"
	"github.com/0x2u/keelson/agent/internal/store"
)

// ---- the table and the mux

func TestTheHandlersAreExactlyTheEndpointsOfTheTable(t *testing.T) {
	r := newRig(t)
	h := r.api.handlers()
	for _, e := range apitypes.Endpoints {
		if _, ok := h[e.Key()]; !ok {
			t.Errorf("no handler for %s", e.Key())
		}
		delete(h, e.Key())
	}
	for k := range h {
		t.Errorf("a handler for %s, which is not in the table", k)
	}
	if _, err := r.api.routes(); err != nil {
		t.Error(err)
	}
}

// ---- authentication

func TestAuthenticationMatrix(t *testing.T) {
	r := newRig(t)

	if a := r.send("GET", "/v2/health", nil, map[string]string{"Authorization": ""}); a.status != 200 {
		t.Errorf("health needs no credential: %d", a.status)
	}
	for name, h := range map[string]map[string]string{
		"no token":    {"Authorization": ""},
		"wrong token": {"Authorization": "Bearer nope"},
		"not bearer":  {"Authorization": "Basic " + testToken},
	} {
		a := r.send("GET", "/v2/info", nil, h)
		if a.status != 401 || a.errorBody(t).Code != apitypes.CodeUnauthorized {
			t.Errorf("%s: %d %s", name, a.status, a.body)
		}
	}
	// An unknown route is refused for the same reason before it is looked up: no enumeration.
	if a := r.send("GET", "/v2/nothing", nil, map[string]string{"Authorization": ""}); a.status != 401 {
		t.Errorf("unauthenticated unknown route: %d", a.status)
	}
	if a := r.get("/v2/info"); a.status != 200 {
		t.Errorf("GET with the token: %d %s", a.status, a.body)
	}
	if a := r.get("/v2/nothing"); a.status != 404 || a.errorBody(t).Code != apitypes.CodeNotFound {
		t.Errorf("unknown route: %d %s", a.status, a.body)
	}
	if a := r.send("PUT", "/v2/info", nil, nil); a.status != 401 {
		t.Errorf("a write with no signature: %d", a.status)
	}

	body := []byte(`{"action":"restart"}`)
	path := "/v2/services/shop%2Fweb@production/actions"
	if a := r.signRaw("POST", path, body); a.status != 200 {
		t.Fatalf("signed POST: %d %s", a.status, a.body)
	}

	// The read token does not authorise a write.
	if a := r.send("POST", path, body, map[string]string{"Authorization": "Bearer " + testToken}); a.status != 401 {
		t.Errorf("a write with the read token: %d", a.status)
	}
	// A signature over another body, another path or another method is bad.
	now := time.Now().Unix()
	const nonce = "test-nonce-0001"
	ts := map[string]string{HeaderTimestamp: itoa(now), HeaderNonce: nonce, HeaderActor: "x"}
	bad := func(name, sig string, h map[string]string, b []byte) {
		t.Helper()
		hh := map[string]string{HeaderSignature: sig}
		for k, v := range ts {
			hh[k] = v
		}
		for k, v := range h {
			hh[k] = v
		}
		if a := r.send("POST", path, b, hh); a.status != 401 {
			t.Errorf("%s: %d %s", name, a.status, a.body)
		}
	}
	bad("signature of another body", Sign(testSecret, now, nonce, "POST", path, []byte(`{"action":"stop"}`)), nil, body)
	bad("signature of another path", Sign(testSecret, now, nonce, "POST", "/v2/other", body), nil, body)
	bad("signature of another method", Sign(testSecret, now, nonce, "PUT", path, body), nil, body)
	bad("signature of another nonce", Sign(testSecret, now, "test-nonce-0002", "POST", path, body), nil, body)
	bad("signed with the read token", Sign(testToken, now, nonce, "POST", path, body), nil, body)
	bad("malformed signature", "zz", nil, body)
	bad("no timestamp", Sign(testSecret, now, nonce, "POST", path, body), map[string]string{HeaderTimestamp: ""}, body)
	bad("no nonce", Sign(testSecret, now, "", "POST", path, body), map[string]string{HeaderNonce: ""}, body)
	bad("a nonce too short", Sign(testSecret, now, "abc", "POST", path, body), map[string]string{HeaderNonce: "abc"}, body)
	old := now - int64(MaxSkew/time.Second) - 60
	bad("expired", Sign(testSecret, old, nonce, "POST", path, body), map[string]string{HeaderTimestamp: itoa(old)}, body)
	fut := now + int64(MaxSkew/time.Second) + 60
	bad("from the future", Sign(testSecret, fut, nonce, "POST", path, body), map[string]string{HeaderTimestamp: itoa(fut)}, body)

	// A signature already served is refused, with the answer of an unknown one.
	sig := Sign(testSecret, now, nonce, "POST", path, body)
	h := map[string]string{HeaderSignature: sig, HeaderTimestamp: itoa(now), HeaderNonce: nonce}
	if a := r.send("POST", path, body, h); a.status != 200 {
		t.Fatalf("first use: %d %s", a.status, a.body)
	}
	if a := r.send("POST", path, body, h); a.status != 401 || a.errorBody(t).Code != apitypes.CodeUnauthorized {
		t.Errorf("replay: %d %s", a.status, a.body)
	}

	// The same request in the same second with another nonce is another request: a double click is not a replay.
	for _, n := range []string{"test-nonce-0003", "test-nonce-0004"} {
		h := map[string]string{HeaderSignature: Sign(testSecret, now, n, "POST", path, body), HeaderTimestamp: itoa(now), HeaderNonce: n}
		if a := r.send("POST", path, body, h); a.status != 200 {
			t.Errorf("identical request, nonce %s: %d %s", n, a.status, a.body)
		}
	}
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

func TestAnAgentWithoutAnEngineRefusesWritesAsForbidden(t *testing.T) {
	r := newRig(t, func(r *rig) { r.deps.Engine = nil })
	a := r.sign("POST", "/v2/services/shop%2Fweb@production/actions", `{"action":"restart"}`)
	if a.status != 403 || a.errorBody(t).Code != apitypes.CodeForbidden {
		t.Errorf("%d %s", a.status, a.body)
	}
}

func TestNewRefusesBadCredentials(t *testing.T) {
	r := newRig(t)
	for name, mod := range map[string]func(*Deps){
		"short token":  func(d *Deps) { d.Token = "short" },
		"short secret": func(d *Deps) { d.DeploySecret = "short" },
		"same":         func(d *Deps) { d.DeploySecret = d.Token },
		"no store":     func(d *Deps) { d.Store = nil },
	} {
		d := r.deps
		mod(&d)
		if _, err := New(d); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// ---- every GET reads, and decodes into its type

// pathOf fills the parameters of an endpoint path with what the rig seeds.
func (r *rig) pathOf(e apitypes.Endpoint, depID string) string {
	rep := strings.NewReplacer(
		"{project}", "shop", "{ref}", "shop%2Fweb@production", "{id}", depID, "{pr}", "7",
		"{container}", "legacy", "{type}", "telegram", "{name}", "ops")
	p := rep.Replace(e.Path)
	switch {
	case strings.HasPrefix(e.Path, "/v2/services/{ref}/runs") || strings.HasSuffix(e.Path, "/backups") ||
		strings.HasSuffix(e.Path, "/live") || strings.HasSuffix(e.Path, "/restore-tests"):
		p = strings.Replace(p, "shop%2Fweb@production", "shop%2Fdb@production", 1)
	case strings.Contains(e.Path, "/config/versions/{id}"):
		// The files of the rig were recorded as the first versions of their histories.
		p = strings.Replace(p, depID, "1", 1)
	}
	return p
}

func TestEveryGETAnswersWithItsDeclaredType(t *testing.T) {
	r := newRig(t)
	ids := r.seedDeployments(3)
	// A connection with a secret has a fingerprint.
	if a := r.sign("PUT", "/v2/connections/telegram/ops", apitypes.ConnectionPut{Secrets: map[string]string{"token": "T"}}); a.status != 200 {
		t.Fatalf("%d %s", a.status, a.body)
	}
	// And a service whose container was replaced has a past log.
	if err := r.deps.PastLogs.(*pastlogs.Store).Keep(context.Background(), webRef, pastlogs.Log{Container: "shop-web-1"}, func(_ context.Context, _ int, fn func(docker.LogLine) error) error {
		return fn(docker.LogLine{Time: time.Now(), Stream: "stdout", Line: "listening"})
	}); err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, e := range apitypes.Endpoints {
		if e.Method != http.MethodGet || e.Stream || e.Auth == apitypes.AuthPublic || e.RawResponse != "" {
			continue
		}
		path := r.pathOf(e, ids[0])
		if i := strings.Index(path, "/versions/"); i > 0 {
			// Version ids are global to the agent: take one of the history asked about.
			var vs apitypes.Page[apitypes.ConfigVersion]
			r.get(path[:i+len("/versions")]).decode(t, &vs)
			path = path[:i+len("/versions/")] + itoa(vs.Items[0].ID)
		}
		if strings.HasSuffix(e.Path, "/logs/past/{id}") {
			past, _ := r.deps.PastLogs.List(webRef)
			path = strings.TrimSuffix(path, ids[0]) + past[0].ID
		}
		if strings.HasSuffix(e.Path, "/system/images/{id}") {
			path = strings.TrimSuffix(path, ids[0]) + webImage.ID
		}
		a := r.get(path)
		if a.status != 200 {
			t.Errorf("%s: %d %s", path, a.status, a.body)
			continue
		}
		v := reflect.New(e.Response)
		a.decode(t, v.Interface())
		seen++
	}
	if seen < 25 {
		t.Errorf("only %d endpoints were read", seen)
	}

	// The two that are not JSON, and the public one.
	if a := r.get("/v2/metrics"); a.status != 200 || !strings.HasPrefix(a.header.Get("Content-Type"), "text/plain") || len(a.body) == 0 {
		t.Errorf("metrics: %d %q", a.status, a.header.Get("Content-Type"))
	}
	var h apitypes.Health
	a := r.send("GET", "/v2/health", nil, nil)
	a.decode(t, &h)
}

func TestAReferenceTravelsAsOneSegmentWithItsSlashEscaped(t *testing.T) {
	r := newRig(t)
	for _, p := range []string{"/v2/services/shop%2Fweb@production", "/v2/services/shop%2Fweb"} {
		a := r.get(p)
		if a.status != 200 {
			t.Fatalf("%s: %d %s", p, a.status, a.body)
		}
		var v apitypes.ServiceView
		a.decode(t, &v)
		if v.Project != "shop" || v.Service != "web" || v.Env != "production" {
			t.Errorf("%s: %+v", p, v.Ref)
		}
	}
	// A slash left as it is makes another route.
	if a := r.get("/v2/services/shop/web@production"); a.status != 404 {
		t.Errorf("unescaped slash: %d", a.status)
	}
	if a := r.get("/v2/services/web%40nowhere%40x"); a.status != 400 && a.status != 404 {
		t.Errorf("a malformed reference: %d %s", a.status, a.body)
	}
	if a := r.get("/v2/services/shop%2Fnope@production"); a.status != 404 {
		t.Errorf("unknown service: %d %s", a.status, a.body)
	}
}

// ---- pagination

func TestAPageCursorIsStableWhileTheListGrows(t *testing.T) {
	r := newRig(t)
	r.seedDeployments(5)
	var first apitypes.Page[apitypes.DeploymentSummary]
	a := r.get("/v2/deployments?limit=2")
	a.decode(t, &first)
	if len(first.Items) != 2 || first.Next == "" {
		t.Fatalf("%+v", first)
	}
	// Two newer deployments appear between the pages: they must not shift what follows.
	r.seedDeployments(2)
	var got []string
	for _, it := range first.Items {
		got = append(got, it.ID)
	}
	next := first.Next
	for next != "" {
		var pg apitypes.Page[apitypes.DeploymentSummary]
		r.get("/v2/deployments?limit=2&cursor="+next).decode(t, &pg)
		for _, it := range pg.Items {
			got = append(got, it.ID)
		}
		next = pg.Next
	}
	if len(got) != 5 {
		t.Fatalf("the original five, once each: %v", got)
	}
	seen := map[string]bool{}
	for _, id := range got {
		if seen[id] {
			t.Errorf("%s twice", id)
		}
		seen[id] = true
	}
	if a := r.get("/v2/deployments?cursor=!!!"); a.status != 400 || a.errorBody(t).Code != apitypes.CodeInvalid {
		t.Errorf("a bad cursor: %d %s", a.status, a.body)
	}
	if a := r.get("/v2/deployments?limit=0"); a.status != 400 {
		t.Errorf("a bad limit: %d", a.status)
	}
	var big apitypes.Page[apitypes.DeploymentSummary]
	r.get("/v2/deployments?limit=100000").decode(t, &big)
	if len(big.Items) != 7 {
		t.Errorf("a limit above the maximum is lowered, not refused: %d items", len(big.Items))
	}
}

func TestListsPagedByKeyAreStable(t *testing.T) {
	r := newRig(t)
	for i, name := range []string{"A", "B", "C"} {
		if a := r.sign("PUT", "/v2/secrets", apitypes.SecretsChange{Scope: "project:shop", Set: map[string]string{"K_" + name: "v" + itoa(int64(i))}}); a.status != 200 {
			t.Fatalf("%d %s", a.status, a.body)
		}
	}
	var all []string
	cursor := ""
	for pages := 0; pages < 10; pages++ {
		var pg apitypes.Page[apitypes.SecretInfo]
		r.get("/v2/secrets?scope=project:shop&limit=1&cursor="+cursor).decode(t, &pg)
		for _, it := range pg.Items {
			all = append(all, it.Name)
		}
		if cursor = pg.Next; cursor == "" {
			break
		}
	}
	if !slices.Equal(all, []string{"K_A", "K_B", "K_C"}) {
		t.Errorf("%v", all)
	}
}

// ---- ETag

func TestAnUnchangedGETAnswers304(t *testing.T) {
	r := newRig(t)
	a := r.get("/v2/projects/shop")
	tag := a.header.Get("ETag")
	if a.status != 200 || tag == "" {
		t.Fatalf("%d %q", a.status, tag)
	}
	b := r.send("GET", "/v2/projects/shop", nil, map[string]string{"If-None-Match": tag})
	if b.status != 304 || len(b.body) != 0 {
		t.Errorf("%d %q", b.status, b.body)
	}
	c := r.send("GET", "/v2/projects/shop", nil, map[string]string{"If-None-Match": `"other"`})
	if c.status != 200 {
		t.Errorf("another tag: %d", c.status)
	}
	d := r.send("GET", "/v2/projects/shop", nil, map[string]string{"If-None-Match": "W/" + tag})
	if d.status != 304 {
		t.Errorf("a weak tag: %d", d.status)
	}
	// An error never carries one.
	if e := r.get("/v2/projects/nope"); e.header.Get("ETag") != "" {
		t.Error("an error has an ETag")
	}
}

// ---- idempotency

func TestAnIdempotencyKeyReplaysTheAnswerAndRefusesAnotherRequest(t *testing.T) {
	r := newRig(t)
	path := "/v2/services/shop%2Fweb/deployments"
	first := r.sign("POST", path, `{"tag":"2"}`, apitypes.HeaderIdempotencyKey, "key-1")
	if first.status != 202 && first.status != 200 {
		t.Fatalf("%d %s", first.status, first.body)
	}
	if first.header.Get(apitypes.HeaderIdempotentReplay) != "" {
		t.Error("the first answer is not a replay")
	}
	again := r.sign("POST", path, `{"tag":"2"}`, apitypes.HeaderIdempotencyKey, "key-1")
	if again.status != first.status || again.header.Get(apitypes.HeaderIdempotentReplay) != "true" || string(again.body) != string(first.body) {
		t.Errorf("replay: %d %q %s", again.status, again.header.Get(apitypes.HeaderIdempotentReplay), again.body)
	}
	if n := r.eng.count("deploy "); n != 1 {
		t.Errorf("the deployment ran %d times", n)
	}
	other := r.sign("POST", "/v2/services/shop%2Fweb/rollback", nil, apitypes.HeaderIdempotencyKey, "key-1")
	if other.status != 409 || other.errorBody(t).Code != apitypes.CodeConflict {
		t.Errorf("same key, another request: %d %s", other.status, other.body)
	}
	if a := r.sign("POST", path, `{"tag":"2"}`, apitypes.HeaderIdempotencyKey, strings.Repeat("k", 300)); a.status != 400 {
		t.Errorf("a long key: %d", a.status)
	}
	// Without a key, the request runs each time.
	r.sign("POST", path, `{"tag":"3"}`)
	r.sign("POST", path, `{"tag":"3"}`)
	if n := r.eng.count("deploy "); n != 3 {
		t.Errorf("without a key: %d runs", n)
	}
}

func TestARefusalIsReplayedAndAFailureOfTheAgentIsNot(t *testing.T) {
	r := newRig(t)
	path := "/v2/services/shop%2Fweb/actions"
	a := r.sign("POST", path, `{"action":"explode"}`, apitypes.HeaderIdempotencyKey, "k-refused")
	b := r.sign("POST", path, `{"action":"explode"}`, apitypes.HeaderIdempotencyKey, "k-refused")
	if a.status != 400 || b.status != 400 || b.header.Get(apitypes.HeaderIdempotentReplay) != "true" {
		t.Errorf("%d %d %q", a.status, b.status, b.header.Get(apitypes.HeaderIdempotentReplay))
	}
}

// ---- errors

func TestErrorsAreMappedToTheirCodesAndStatus(t *testing.T) {
	r := newRig(t)
	ids := r.seedDeployments(1)
	cases := []struct {
		name   string
		a      resp
		status int
		code   apitypes.ErrorCode
	}{
		{"unknown project", r.get("/v2/projects/nope"), 404, apitypes.CodeNotFound},
		{"unknown deployment", r.get("/v2/deployments/nope"), 404, apitypes.CodeNotFound},
		{"bad body", r.sign("POST", "/v2/services/shop%2Fweb/actions", `{"action":`), 400, apitypes.CodeInvalid},
		{"unknown field", r.sign("POST", "/v2/services/shop%2Fweb/actions", `{"action":"stop","x":1}`), 400, apitypes.CodeInvalid},
		{"two values", r.sign("POST", "/v2/services/shop%2Fweb/actions", `{"action":"stop"}{"action":"stop"}`), 400, apitypes.CodeInvalid},
		{"unknown action", r.sign("POST", "/v2/services/shop%2Fweb/actions", `{"action":"explode"}`), 400, apitypes.CodeInvalid},
		{"cancel a deployment that is not running", r.sign("POST", "/v2/deployments/"+ids[0]+"/cancel", nil), 200, ""},
		{"method not allowed", r.get("/v2/health/x"), 404, apitypes.CodeNotFound},
		{"too large", r.sign("POST", "/v2/services/shop%2Fweb/actions", `{"action":"`+strings.Repeat("a", 70<<10)+`"}`), 413, apitypes.CodeInvalid},
	}
	for _, c := range cases {
		if c.a.status != c.status {
			t.Errorf("%s: %d %s", c.name, c.a.status, c.a.body)
			continue
		}
		if c.code != "" {
			if b := c.a.errorBody(t); b.Code != c.code || b.Error == "" {
				t.Errorf("%s: %+v", c.name, b)
			}
		}
	}

	// The engine's failures map to their kind and never leak their text.
	for _, tc := range []struct {
		err    error
		status int
		code   apitypes.ErrorCode
	}{
		{context.DeadlineExceeded, 503, apitypes.CodeUnavailable},
		{store.ErrNotFound, 404, apitypes.CodeNotFound},
		{store.ErrInvalidTransition, 409, apitypes.CodeConflict},
		{errBoom, 500, apitypes.CodeInternal},
	} {
		r.eng.err = tc.err
		a := r.sign("POST", "/v2/services/shop%2Fweb/rollback", nil)
		b := a.errorBody(t)
		if a.status != tc.status || b.Code != tc.code {
			t.Errorf("%v: %d %+v", tc.err, a.status, b)
		}
		if strings.Contains(string(a.body), "boom-secret-detail") {
			t.Errorf("the answer quotes the cause: %s", a.body)
		}
	}
	r.eng.err = nil
}

type boom struct{}

func (boom) Error() string { return "boom-secret-detail" }

var errBoom error = boom{}

func TestAnUnavailablePartAnswersUnavailable(t *testing.T) {
	r := newRig(t, func(r *rig) { r.deps.Notifier = nil })
	a := r.get("/v2/notifications/history")
	if a.status != 503 || a.errorBody(t).Code != apitypes.CodeUnavailable {
		t.Errorf("%d %s", a.status, a.body)
	}
}

func TestAnotherServerThatIsGoneIsToldOnThisOnesChannels(t *testing.T) {
	r := newRig(t)
	since := time.Now().Add(-5 * time.Minute)
	var out apitypes.ServerReportResult
	r.sign("POST", "/v2/notifications/server", apitypes.ServerReport{Server: "helios", State: apitypes.ServerUnreachable, Since: since}).decode(t, &out)
	r.sign("POST", "/v2/notifications/server", apitypes.ServerReport{Server: "helios", State: apitypes.ServerRecovered, Since: since})
	if len(out.Channels) != 1 || len(r.notes.told) != 2 {
		t.Fatalf("%+v %+v", out, r.notes.told)
	}
	down, up := r.notes.told[0], r.notes.told[1]
	if down.Type != notify.EventServerUnreachable || down.Server != "helios" || down.Severity != notify.SeverityCritical || !strings.Contains(down.Message, "(5m)") {
		t.Errorf("%+v", down)
	}
	if up.Type != notify.EventServerRecovered || up.Severity != notify.SeverityInfo {
		t.Errorf("%+v", up)
	}
	for name, bad := range map[string]apitypes.ServerReport{
		"no name":         {State: apitypes.ServerUnreachable, Since: since},
		"a name of lines": {Server: "a\nb", State: apitypes.ServerUnreachable, Since: since},
		"no state":        {Server: "helios", Since: since},
		"no time":         {Server: "helios", State: apitypes.ServerUnreachable},
		"the future":      {Server: "helios", State: apitypes.ServerUnreachable, Since: time.Now().Add(time.Hour)},
	} {
		if a := r.sign("POST", "/v2/notifications/server", bad); a.status != 400 {
			t.Errorf("%s: %d", name, a.status)
		}
	}
	if len(r.notes.told) != 2 {
		t.Errorf("a refused report was sent")
	}
}

// ---- configuration

func (r *rig) shopDoc(t *testing.T) apitypes.ConfigDocument {
	t.Helper()
	var d apitypes.ConfigDocument
	r.get("/v2/projects/shop/config").decode(t, &d)
	return d
}

func TestPuttingAConfigurationWithAStaleBaseHashIsRefusedAsChanged(t *testing.T) {
	r := newRig(t)
	doc := r.shopDoc(t)
	if doc.Hash == "" || doc.Hash != doc.AppliedHash {
		t.Fatalf("%+v", doc)
	}
	edited := strings.Replace(doc.Content, "image: nginx:1", "image: nginx:2", 1)

	a := r.sign("PUT", "/v2/projects/shop/config", apitypes.ConfigPutRequest{Content: edited, BaseHash: doc.Hash, Comment: "bump"})
	if a.status != 200 {
		t.Fatalf("%d %s", a.status, a.body)
	}
	var out apitypes.ConfigOutcome
	a.decode(t, &out)
	if out.Unchanged || out.Version == 0 || out.Hash == doc.Hash || !strings.Contains(out.Content, "nginx:2") {
		t.Errorf("%+v", out)
	}

	// The same base hash again: somebody changed it since.
	b := r.sign("PUT", "/v2/projects/shop/config", apitypes.ConfigPutRequest{Content: edited + "# again\n", BaseHash: doc.Hash})
	eb := b.errorBody(t)
	if b.status != 409 || eb.Code != apitypes.CodeChanged || eb.Hash != out.Hash {
		t.Errorf("put: %d %+v", b.status, eb)
	}
	c := r.sign("PATCH", "/v2/projects/shop/config", apitypes.ConfigPatchRequest{BaseHash: doc.Hash,
		Ops: []model.Op{{Op: "set", Path: []any{"services", "web", "image"}, Value: "nginx:3"}}})
	eb = c.errorBody(t)
	if c.status != 409 || eb.Code != apitypes.CodeChanged || eb.Hash != out.Hash {
		t.Errorf("patch: %d %+v", c.status, eb)
	}

	// With the current hash, the patch applies and keeps the comments.
	d := r.sign("PATCH", "/v2/projects/shop/config", apitypes.ConfigPatchRequest{BaseHash: out.Hash,
		Ops: []model.Op{{Op: "set", Path: []any{"services", "web", "image"}, Value: "nginx:3"}}})
	if d.status != 200 {
		t.Fatalf("%d %s", d.status, d.body)
	}
	var out2 apitypes.ConfigOutcome
	d.decode(t, &out2)
	if !strings.Contains(out2.Content, "nginx:3") || out2.Hash == out.Hash {
		t.Errorf("%+v", out2)
	}

	// The history has the versions and a version can be put back.
	var vs apitypes.Page[apitypes.ConfigVersion]
	r.get("/v2/projects/shop/config/versions").decode(t, &vs)
	if len(vs.Items) < 3 {
		t.Fatalf("%d versions", len(vs.Items))
	}
	// An unchanged write says so.
	e := r.sign("PUT", "/v2/projects/shop/config", apitypes.ConfigPutRequest{Content: out2.Content, BaseHash: out2.Hash})
	var out3 apitypes.ConfigOutcome
	e.decode(t, &out3)
	if e.status != 200 || !out3.Unchanged || out3.Version != 0 {
		t.Errorf("%d %+v", e.status, out3)
	}
}

func TestAnInvalidConfigurationIsRefusedWithItsIssuesAndLines(t *testing.T) {
	r := newRig(t)
	doc := r.shopDoc(t)
	bad := "schema: 2\nproject: shop\nservices:\n  web:\n    kind: container\n    image: nginx:1\n    flavour: spicy\n"
	for name, a := range map[string]resp{
		"put":      r.sign("PUT", "/v2/projects/shop/config", apitypes.ConfigPutRequest{Content: bad, BaseHash: doc.Hash}),
		"validate": r.sign("POST", "/v2/projects/shop/config/validate", apitypes.ValidateRequest{Content: bad}),
	} {
		if name == "validate" {
			var v apitypes.ValidateResult
			a.decode(t, &v)
			if a.status != 200 || v.OK || len(v.Issues) == 0 || v.Issues[0].Line == 0 {
				t.Errorf("validate: %d %+v", a.status, v)
			}
			continue
		}
		b := a.errorBody(t)
		if a.status != 400 || b.Code != apitypes.CodeInvalid || len(b.Issues) == 0 || b.Issues[0].Line == 0 || !strings.Contains(b.Issues[0].Message, "flavour") {
			t.Errorf("%s: %d %+v", name, a.status, b)
		}
	}
	// Nothing was written.
	if after := r.shopDoc(t); after.Hash != doc.Hash {
		t.Error("a refused document changed the file")
	}
	// A patch that cannot be applied is refused as invalid.
	a := r.sign("PATCH", "/v2/projects/shop/config", apitypes.ConfigPatchRequest{BaseHash: doc.Hash, Ops: []model.Op{{Op: "set", Path: []any{"services", "web", "flavour"}, Value: "x"}}})
	if a.status != 400 || a.errorBody(t).Code != apitypes.CodeInvalid {
		t.Errorf("patch: %d %s", a.status, a.body)
	}
	// So is a file that does not parse.
	a = r.sign("PUT", "/v2/projects/shop/config", apitypes.ConfigPutRequest{Content: "a: [", BaseHash: doc.Hash})
	if b := a.errorBody(t); a.status != 400 || b.Code != apitypes.CodeInvalid || len(b.Issues) == 0 {
		t.Errorf("syntax: %d %+v", a.status, b)
	}
}

func TestCreatingAndDeletingAProject(t *testing.T) {
	r := newRig(t)
	doc := "schema: 2\nproject: blog\nservices:\n  web:\n    kind: container\n    image: nginx:1\n"
	a := r.sign("PUT", "/v2/projects/blog/config", apitypes.ConfigPutRequest{Content: doc})
	if a.status != 200 {
		t.Fatalf("%d %s", a.status, a.body)
	}
	if b := r.get("/v2/projects/blog"); b.status != 200 {
		t.Errorf("%d %s", b.status, b.body)
	}
	// A base hash on a file that does not exist is a change, not a creation.
	c := r.sign("PUT", "/v2/projects/ghost/config", apitypes.ConfigPutRequest{Content: strings.Replace(doc, "blog", "ghost", 1), BaseHash: "abc"})
	if c.status == 200 {
		t.Errorf("created with a base hash: %s", c.body)
	}
	// Its service was never deployed, so there is nothing to stop.
	r.eng.stopErr = &docker.Error{Status: 404, Message: "no such container"}
	d := r.sign("DELETE", "/v2/projects/blog?volumes=keep", nil)
	if d.status != 200 {
		t.Fatalf("%d %s", d.status, d.body)
	}
	if b := r.get("/v2/projects/blog"); b.status != 404 {
		t.Errorf("after the delete: %d", b.status)
	}
}

// The project is gone by the time its volumes are: one that cannot be deleted is named, and the others go.
func TestDeletingAProjectWithItsVolumes(t *testing.T) {
	var containersGone bool
	r := newRig(t, func(r *rig) {
		r.deps.RemoveVolume = func(_ context.Context, name string) (bool, error) {
			containersGone = slices.Contains(r.eng.calls, "remove blog")
			if strings.HasSuffix(name, "-shared") {
				return false, &docker.Error{Status: 409, Message: "volume is in use"}
			}
			return !strings.HasSuffix(name, "-unborn"), nil
		}
	})
	doc := "schema: 2\nproject: blog\nresources: {volumes: {data: {}, shared: {}, unborn: {}}}\nservices:\n  web:\n    kind: container\n    image: nginx:1\n    run: {volumes: ['data:/a', 'shared:/b', 'unborn:/c']}\n"
	if a := r.sign("PUT", "/v2/projects/blog/config", apitypes.ConfigPutRequest{Content: doc}); a.status != 200 {
		t.Fatalf("%d %s", a.status, a.body)
	}
	d := r.sign("DELETE", "/v2/projects/blog?volumes=delete", nil)
	var out apitypes.ProjectDeleted
	if err := json.Unmarshal(d.body, &out); err != nil || d.status != 200 {
		t.Fatalf("%d %s", d.status, d.body)
	}
	if !slices.Equal(out.Volumes, []string{"keelson-blog-production-data"}) || !slices.Equal(out.VolumesLeft, []string{"keelson-blog-production-shared"}) {
		t.Errorf("deleted %v, left %v", out.Volumes, out.VolumesLeft)
	}
	if !containersGone {
		t.Error("the containers must go first: they hold the volumes")
	}
}

// ---- secrets never come back

func TestNoAnswerEverCarriesASecretValue(t *testing.T) {
	r := newRig(t)
	ids := r.seedDeployments(2)
	if a := r.sign("PUT", "/v2/secrets", apitypes.SecretsChange{Scope: "project:shop", Set: map[string]string{"API_KEY": secretValue}}); a.status != 200 {
		t.Fatalf("%d %s", a.status, a.body)
	} else if strings.Contains(string(a.body), secretValue) {
		t.Errorf("the write answer quotes the value: %s", a.body)
	}
	if a := r.sign("PUT", "/v2/connections/telegram/ops", apitypes.ConnectionPut{Secrets: map[string]string{"token": secretValue + "-conn"}}); a.status != 200 {
		t.Fatalf("%d %s", a.status, a.body)
	} else if strings.Contains(string(a.body), secretValue) {
		t.Errorf("the connection answer quotes the value: %s", a.body)
	}
	if a := r.sign("PUT", "/v2/connections/s3/backups", apitypes.ConnectionPut{Secrets: map[string]string{"secret_access_key": identityKey}}); a.status != 200 {
		t.Fatalf("%d %s", a.status, a.body)
	}

	needles := []string{secretValue, identityKey}
	for _, e := range apitypes.Endpoints {
		if e.Method != http.MethodGet || e.Stream || e.Auth == apitypes.AuthPublic {
			continue
		}
		a := r.get(r.pathOf(e, ids[0]))
		for _, n := range needles {
			if strings.Contains(string(a.body), n) {
				t.Errorf("%s answers a secret value: %s", e.Path, a.body)
			}
		}
	}
	// The streams, the audit and the events: what the writes above left behind.
	for _, p := range []string{"/v2/audit", "/v2/notifications/history", "/v2/services/shop%2Fweb/logs?follow=false", "/v2/deployments/" + ids[0] + "/events"} {
		a := r.sseGet(p, "", time.Second)
		for _, n := range needles {
			if strings.Contains(a, n) {
				t.Errorf("%s: a secret value: %s", p, a)
			}
		}
	}
	var evs []store.ServerEvent
	evs, _ = r.st.EventsAfter(context.Background(), 0, 0)
	for _, e := range evs {
		for _, n := range needles {
			if strings.Contains(string(e.Data), n) {
				t.Errorf("event %s: %s", e.Type, e.Data)
			}
		}
	}
	// Nor does the log of the agent.
	for _, n := range needles {
		if strings.Contains(r.logs.String(), n) {
			t.Error("the agent's log holds a secret value")
		}
	}
	// What a client may know: that the connection has its secret, and that the name is set.
	var cs apitypes.Page[apitypes.ConnectionView]
	r.get("/v2/connections").decode(t, &cs)
	var found bool
	for _, c := range cs.Items {
		if c.Name == "telegram/ops" {
			found = true
			if len(c.SecretsSet) == 0 {
				t.Errorf("the connection does not say its secret is set: %+v", c)
			}
		}
	}
	if !found {
		t.Error("telegram/ops is not listed")
	}
	if r.changed == 0 {
		t.Error("writing a connection did not tell the agent to reload")
	}
}

// ---- streams

// sseGet reads a stream for at most d and returns what arrived.
func (r *rig) sseGet(path, lastID string, d time.Duration) string {
	r.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), d)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", r.srv.URL+path, nil)
	if err != nil {
		r.t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+testToken)
	if lastID != "" {
		req.Header.Set("Last-Event-ID", lastID)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	var b strings.Builder
	sc := bufio.NewScanner(res.Body)
	for sc.Scan() {
		b.WriteString(sc.Text() + "\n")
	}
	return b.String()
}

// frames splits the text of a stream into (id, event, data) triples.
type frame struct{ id, event, data string }

func frames(text string) []frame {
	var out []frame
	for _, block := range strings.Split(text, "\n\n") {
		var f frame
		for _, l := range strings.Split(block, "\n") {
			switch {
			case strings.HasPrefix(l, "id: "):
				f.id = l[4:]
			case strings.HasPrefix(l, "event: "):
				f.event = l[7:]
			case strings.HasPrefix(l, "data: "):
				f.data = l[6:]
			}
		}
		if f.event != "" {
			out = append(out, f)
		}
	}
	return out
}

func TestTheEventStreamResumesAndAsksForAResyncWhenItsPositionIsTooOld(t *testing.T) {
	r := newRig(t)
	add := func(typ apitypes.EventType, at time.Time) int64 {
		seq, err := r.st.AddServerEvent(context.Background(), store.ServerEvent{Time: at, Type: string(typ), Ref: webRef, Data: json.RawMessage(`{"state":"live","previous":"stopped"}`)})
		if err != nil {
			t.Fatal(err)
		}
		return seq
	}
	old := time.Now().Add(-48 * time.Hour)
	s1, s2, s3 := add(apitypes.EventServiceState, old), add(apitypes.EventServiceState, old), add(apitypes.EventServiceState, time.Now())

	// Resuming from the first one gets the two after it, in order, with their ids.
	fs := frames(r.sseGet("/v2/events", itoa(s1), 700*time.Millisecond))
	if len(fs) != 2 || fs[0].id != itoa(s2) || fs[1].id != itoa(s3) || fs[0].event != string(apitypes.EventServiceState) {
		t.Fatalf("%+v", fs)
	}
	var ev apitypes.ServerEvent
	if err := json.Unmarshal([]byte(fs[0].data), &ev); err != nil || ev.Seq != s2 || ev.Service != "web" {
		t.Errorf("%v %+v", err, ev)
	}
	// A position of another history (ahead of the newest) is a resync.
	fs = frames(r.sseGet("/v2/events", itoa(s3+100), time.Second))
	if len(fs) == 0 || fs[0].event != string(apitypes.EventResync) {
		t.Errorf("ahead: %+v", fs)
	}
	// So is a position whose successors were pruned: a hole after it.
	if _, err := r.st.Prune(context.Background(), store.RetentionPolicy{ServerEvents: time.Hour}, time.Now()); err != nil {
		t.Fatal(err)
	}
	fs = frames(r.sseGet("/v2/events", itoa(s1), 700*time.Millisecond))
	if len(fs) == 0 || fs[0].event != string(apitypes.EventResync) {
		t.Fatalf("pruned: %+v", fs)
	}
	if fs[len(fs)-1].id != itoa(s3) {
		t.Errorf("after the resync the stream goes on: %+v", fs)
	}
	// Without a position, only what comes next: nothing here.
	if fs = frames(r.sseGet("/v2/events", "", time.Second)); len(fs) != 0 {
		t.Errorf("no position: %+v", fs)
	}
	if a := r.get("/v2/events?after=x"); a.status != 400 {
		t.Errorf("a bad position: %d", a.status)
	}
	// The filters keep one project's events.
	fs = frames(r.sseGet("/v2/events?project=other&after="+itoa(s1), "", time.Second))
	for _, f := range fs {
		if f.event == string(apitypes.EventServiceState) {
			t.Errorf("filtered out, still sent: %+v", f)
		}
	}
}

func TestAWriteTellsTheEventStream(t *testing.T) {
	r := newRig(t)
	if a := r.sign("PUT", "/v2/secrets", apitypes.SecretsChange{Scope: "project:shop", Set: map[string]string{"API_KEY": "x"}}); a.status != 200 {
		t.Fatalf("%d %s", a.status, a.body)
	}
	fs := frames(r.sseGet("/v2/events", "0", time.Second))
	var types []string
	for _, f := range fs {
		types = append(types, f.event)
	}
	if !slices.Contains(types, string(apitypes.EventSecretsChanged)) {
		t.Errorf("%v", types)
	}
}

func TestTheEventsOfADeploymentAreReplayedThenEnded(t *testing.T) {
	r := newRig(t)
	ids := r.seedDeployments(1)
	ctx := context.Background()
	for _, m := range []string{"pulling", "starting"} {
		if err := r.st.AddEvent(ctx, ids[0], "info", m, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	// Not final: the stream stays open until the client leaves.
	open := frames(r.sseGet("/v2/deployments/"+ids[0]+"/events", "", 700*time.Millisecond))
	if len(open) != 2 || open[0].event != "event" {
		t.Fatalf("%+v", open)
	}
	var e apitypes.Event
	if err := json.Unmarshal([]byte(open[0].data), &e); err != nil || e.Message != "pulling" {
		t.Errorf("%v %+v", err, e)
	}
	// Resumed after the first line, only the second comes.
	resumed := frames(r.sseGet("/v2/deployments/"+ids[0]+"/events", open[0].id, 700*time.Millisecond))
	if len(resumed) != 1 || resumed[0].id != open[1].id {
		t.Errorf("%+v", resumed)
	}
	// Final: the log, then "end", and the stream closes by itself.
	if err := r.st.SetStatus(ctx, ids[0], store.StatusRunning, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := r.st.Finish(ctx, ids[0], store.StatusSucceeded, "", "nginx:1", time.Now()); err != nil {
		t.Fatal(err)
	}
	done := frames(r.sseGet("/v2/deployments/"+ids[0]+"/events", "", 5*time.Second))
	if len(done) != 3 || done[2].event != "end" {
		t.Errorf("%+v", done)
	}
	if a := r.get("/v2/deployments/nope/events"); a.status != 404 {
		t.Errorf("unknown: %d", a.status)
	}
}

func TestTheStreamsAreCapped(t *testing.T) {
	r := newRig(t, func(r *rig) { r.deps.MaxStreams = 1; r.docker.block = true })
	done := make(chan string, 1)
	go func() { done <- r.sseGet("/v2/services/shop%2Fweb/logs", "", 700*time.Millisecond) }()
	time.Sleep(400 * time.Millisecond)
	if a := r.get("/v2/events"); a.status != 429 || a.errorBody(t).Code != apitypes.CodeBusy {
		t.Errorf("%d %s", a.status, a.body)
	}
	<-done
}

// ---- the writes answer with their declared types

// The project has a database and a job, which a preview does not deploy: what the template lists is what a request names.
func TestAPreviewIsAskedForWithTheServicesItsTemplateLists(t *testing.T) {
	r := newRig(t)
	var page apitypes.Page[apitypes.Environment]
	a := r.get("/v2/projects/shop/environments")
	if err := json.Unmarshal(a.body, &page); err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(page.Items, func(e apitypes.Environment) bool { return e.Name == "previews" })
	if i < 0 || !slices.Equal(page.Items[i].Services, []string{"web"}) {
		t.Fatalf("the template lists its services: %s", a.body)
	}
	services := map[string]apitypes.DeployRequest{}
	for _, name := range page.Items[i].Services {
		services[name] = apitypes.DeployRequest{Sha: "abc"}
	}
	if a := r.sign("PUT", "/v2/projects/shop/environments/7", apitypes.EnvironmentPut{Services: services}); a.status != 201 {
		t.Fatalf("status %d: %s", a.status, a.body)
	}
}

func TestEveryWriteAnswersWithItsDeclaredType(t *testing.T) {
	r := newRig(t)
	ids := r.seedDeployments(1)
	dbPath := "/v2/services/shop%2Fdb@production"
	bodies := map[string]any{
		"POST /v2/services/{ref}/actions":              apitypes.ActionRequest{Action: "restart"},
		"POST /v2/services/{ref}/deployments":          apitypes.DeployRequest{Tag: "2"},
		"POST /v2/deployments/{id}/retry":              nil,
		"POST /v2/services/{ref}/rollback":             nil,
		"POST /v2/services/{ref}/promote":              apitypes.PromoteRequest{To: "staging"},
		"PUT /v2/projects/{project}/environments/{pr}": apitypes.EnvironmentPut{Services: map[string]apitypes.DeployRequest{"web": {Sha: "abc"}}},
		"POST /v2/services/{ref}/runs":                 apitypes.RunRequest{},
		"POST /v2/services/{ref}/backups":              apitypes.BackupRequest{},
		"POST /v2/services/{ref}/restore":              apitypes.RestoreRequest{Backup: "db/b2", Identity: identityKey},
		"POST /v2/server/backups/restore":              apitypes.ServerRestoreRequest{Backup: serverBackupKey, Identity: identityKey},
		"POST /v2/server/recovery-drill":               apitypes.RecoveryDrillRequest{Identity: identityKey},
		"POST /v2/services/{ref}/restore-test":         apitypes.RestoreTestRequest{Identity: identityKey},
		"POST /v2/services/{ref}/verify-key":           apitypes.VerifyKeyRequest{Identity: identityKey},
		"POST /v2/server/observed/{container}/adopt":   apitypes.AdoptRequest{Ref: model.Of("shop", "legacy", "production")},
		"POST /v2/notifications/test":                  nil,
		"POST /v2/notifications/server":                apitypes.ServerReport{Server: "helios", State: apitypes.ServerUnreachable, Since: time.Now().Add(-time.Hour)},
		"POST /v2/notifications/site":                  apitypes.SiteReport{Host: "shop.example.com", Server: "helios", State: apitypes.SiteStateDown, Since: time.Now().Add(-time.Hour), Outcome: apitypes.SiteUnreachable},
		"POST /v2/sites/visit":                         apitypes.SiteVisitRequest{Hosts: []string{"shop.example.com"}},
		"POST /v2/connections/{type}/{name}/test":      nil,
		"PUT /v2/connections/{type}/{name}":            apitypes.ConnectionPut{Secrets: map[string]string{"token": "T"}},
		"PUT /v2/secrets":                              apitypes.SecretsChange{Scope: "project:shop", Set: map[string]string{"API_KEY": "v"}},
		"POST /v2/projects/{project}/config/validate":  apitypes.ValidateRequest{Content: shopYAML},
		"POST /v2/server/config/validate":              apitypes.ValidateRequest{Content: serverYAML},
		"POST /v2/services/{ref}/rotate-password":      apitypes.RotatePasswordRequest{Confirm: "shop/db@production"},
		"POST /v2/server/postgres/update":              nil,
		"POST /v2/server/postgres/upgrade":             apitypes.PostgresUpgradeRequest{Version: 18},
		"POST /v2/server/postgres/revert":              apitypes.PostgresRevertRequest{Version: 16},
	}
	for _, e := range apitypes.Endpoints {
		body, ok := bodies[e.Key()]
		if !ok {
			continue
		}
		path := strings.NewReplacer("{project}", "shop", "{ref}", "shop%2Fweb@production", "{id}", ids[0], "{pr}", "7",
			"{container}", "legacy", "{type}", "telegram", "{name}", "ops").Replace(e.Path)
		if strings.HasSuffix(e.Path, "/runs") || strings.HasSuffix(e.Path, "/backups") || strings.HasSuffix(e.Path, "/restore") ||
			strings.HasSuffix(e.Path, "/restore-test") || strings.HasSuffix(e.Path, "/verify-key") || strings.HasSuffix(e.Path, "/rotate-password") {
			path = strings.Replace(path, "/v2/services/shop%2Fweb@production", dbPath, 1)
		}
		if strings.HasSuffix(e.Path, "/runs") {
			path = strings.Replace(path, dbPath, "/v2/services/shop%2Ftick@production", 1)
		}
		a := r.sign(e.Method, path, body)
		if a.status != 200 && a.status != 201 && a.status != 202 {
			t.Errorf("%s: %d %s", e.Key(), a.status, a.body)
			continue
		}
		v := reflect.New(e.Response)
		a.decode(t, v.Interface())
	}

	// And the ones that answer nothing.
	if a := r.sign("DELETE", "/v2/projects/shop/environments/7", nil); a.status != 204 {
		t.Errorf("delete environment: %d %s", a.status, a.body)
	}
	if a := r.sign("DELETE", "/v2/connections/telegram/ops", nil); a.status != 204 && a.status != 409 {
		t.Errorf("delete connection: %d %s", a.status, a.body)
	}
	if a := r.sign("DELETE", "/v2/secrets?scope=project:shop", nil); a.status != 200 {
		t.Errorf("delete secrets: %d %s", a.status, a.body)
	}
}
