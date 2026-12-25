package proxy

import (
	"encoding/json"
	"regexp"
	"strings"
	"testing"
	"time"
)

// handleOf is the handler chain of the only vhost of d, as JSON and as the names of its handlers.
func handleOf(t *testing.T, v Vhost) (string, []string) {
	t.Helper()
	cfg := mustBuild(t, Desired{Vhosts: []Vhost{v}})
	route := cfg["apps"].(map[string]any)["http"].(map[string]any)["servers"].(map[string]any)[serverName].(map[string]any)["routes"].([]any)[0]
	handle := route.(map[string]any)["handle"].([]any)
	var names []string
	for _, h := range handle {
		names = append(names, h.(map[string]any)["handler"].(string))
	}
	b, err := json.Marshal(handle)
	if err != nil {
		t.Fatal(err)
	}
	return string(b), names
}

func protected(a *Auth, h Handler) Vhost {
	return Vhost{ID: "a", Hosts: []string{"a.example.com"}, Auth: a, Rules: []Rule{{Handler: h}}}
}

var alice = []Account{{Name: "alice", Hash: "$2a$10$abc"}}

func TestAuthComesBeforeWhatAnswers(t *testing.T) {
	up := Upstream{Address: "127.0.0.1:1"}
	cases := []struct {
		name string
		v    Vhost
		want string
	}{
		{"upstream", protected(&Auth{Users: alice}, up), "authentication headers reverse_proxy"},
		{"forwarded", protected(&Auth{Users: alice, Forward: true}, up), "authentication reverse_proxy"},
		{"redirect", protected(&Auth{Users: alice}, Redirect{To: "https://b.example.com"}), "authentication headers static_response"},
		{"files", protected(&Auth{Users: alice}, Files{Sources: []FileSource{{Root: "/r"}}}), "authentication headers subroute"},
		{"stopped", protected(&Auth{Users: alice}, Down{}), "authentication headers static_response"},
		{"excepted", protected(&Auth{Users: alice, Except: []string{"/healthz"}}, up), "subroute reverse_proxy"},
		{"behind headers and allow", Vhost{ID: "a", Hosts: []string{"a.example.com"}, Headers: map[string]string{"X": "1"}, Allow: []string{"10.0.0.0/8"}, Auth: &Auth{Users: alice}, Rules: []Rule{{Handler: up}}},
			"headers subroute authentication headers reverse_proxy"},
	}
	for _, c := range cases {
		body, names := handleOf(t, c.v)
		if got := strings.Join(names, " "); got != c.want {
			t.Errorf("%s: handlers %q, want %q", c.name, got, c.want)
		}
		for _, part := range []string{`"username":"alice"`, `"password":"$2a$10$abc"`, `"algorithm":"bcrypt"`, `"hash_cache":{}`} {
			if !strings.Contains(body, part) {
				t.Errorf("%s: %s missing in %s", c.name, part, body)
			}
		}
	}
	body, _ := handleOf(t, protected(&Auth{Users: alice, Realm: "Staging", Except: []string{"/healthz"}, Forward: true}, up))
	if !strings.Contains(body, `"realm":"Staging"`) || strings.Contains(body, `"delete"`) {
		t.Errorf("forward keeps the Authorization header and the realm is given: %s", body)
	}
}

// A protection that cannot be set up lets nobody in: not through the excepted paths either.
func TestAClosedRouteAnswersNobody(t *testing.T) {
	for _, a := range []*Auth{
		{Closed: "the secret X of user alice has no value", Except: []string{"/healthz"}},
		{Closed: "half filled", Users: alice},
		{}, // nobody could pass: never open
	} {
		body, names := handleOf(t, protected(a, Upstream{Address: "127.0.0.1:1"}))
		if len(names) != 1 || names[0] != "static_response" || !strings.Contains(body, `"status_code":503`) {
			t.Errorf("%+v: %s", a, body)
		}
		if strings.Contains(body, "secret") || strings.Contains(body, "alice") {
			t.Errorf("the public answer says why the route is closed: %s", body)
		}
	}
	d := Desired{Vhosts: []Vhost{protected(&Auth{Closed: "why"}, Upstream{Address: "127.0.0.1:1"})}}
	if r := Describe(d); !r[0].Protected || r[0].Closed != "why" {
		t.Errorf("the view must say it: %+v", r)
	}
}

// openTo tells whether a request line passes without a password, by the two expressions Caddy is given.
func openTo(prefixes []string, uri string) bool {
	return regexp.MustCompile(openPattern(prefixes)).MatchString(uri) && !regexp.MustCompile(ambiguousPath).MatchString(uri)
}

func TestOpenPathsCannotBeReachedByTricks(t *testing.T) {
	prefixes := []string{"/healthz", "/webhooks/", "/.well-known", "/assets/*"}
	for _, uri := range []string{
		"/healthz", "/healthz/", "/healthz/live", "/healthz?x=1", "/healthz?next=//a/../%2e", "/webhooks", "/webhooks/github",
		"/.well-known/security.txt", "/assets/a%20b.png", "/assets/..a/x",
	} {
		if !openTo(prefixes, uri) {
			t.Errorf("%q should be open", uri)
		}
	}
	for _, uri := range []string{
		"/", "/admin", "/healthzadmin", "/healthz-admin", "/Healthz", "/HEALTHZ/x", "/admin/healthz", "/admin?/healthz",
		"//healthz", "//healthz/../admin", "/healthz//../admin", "/healthz/../admin", "/healthz/..", "/healthz/./x", "/healthz/..?a",
		"/admin/../healthz", "/healthz/..;/admin", "/healthz;/admin", `/healthz/..\admin`, "/healthz#/x",
		"/healthz/%2e%2e/admin", "/healthz/%2E./admin", "/healthz%2f..%2fadmin", "/healthz%2F", "/healthz/%5c..%5cadmin",
		"/healthz/%252e%252e/admin", "/healthz/%c0%ae%c0%ae/admin", "/healthz/%00", "/healthz/%3b",
		"https://a.example.com/healthz", "*", "",
	} {
		if openTo(prefixes, uri) {
			t.Errorf("%q must ask for the password", uri)
		}
	}
	// The expression Caddy is given holds these two patterns and reads the raw request line.
	expr := openPaths(prefixes)
	for _, part := range []string{`{http.request.orig_uri}.matches(r"` + openPattern(prefixes) + `")`, `!{http.request.orig_uri}.matches(r"` + ambiguousPath + `")`} {
		if !strings.Contains(expr, part) {
			t.Errorf("%s missing in %s", part, expr)
		}
	}
}

func TestTuningIsOnTheProxyAndNowhereElse(t *testing.T) {
	tuning := Tuning{DialTimeout: 2 * time.Second, ReadTimeout: time.Minute, WriteTimeout: 90 * time.Second, FlushInterval: -1, MaxBody: 1 << 20}
	v := Vhost{ID: "a", Hosts: []string{"a.example.com"}, Tuning: tuning, Rules: []Rule{{Handler: Proxy{URL: "https://nas.example.com"}}}}
	body, names := handleOf(t, v)
	if strings.Join(names, " ") != "request_body reverse_proxy" {
		t.Fatalf("handlers %v", names)
	}
	for _, part := range []string{`"max_size":1048576`, `"flush_interval":-1`, `"dial_timeout":"2s"`, `"read_timeout":"1m0s"`, `"write_timeout":"1m30s"`, `"protocol":"http"`, `"tls":{}`} {
		if !strings.Contains(body, part) {
			t.Errorf("%s missing in %s", part, body)
		}
	}

	v.Tuning, v.Rules = Tuning{FlushInterval: 100 * time.Millisecond}, []Rule{{Handler: Upstream{Address: "127.0.0.1:1", Canary: &Canary{Upstream: "127.0.0.1:2", Percent: 10, Key: "k"}}}}
	body, names = handleOf(t, v)
	if len(names) != 1 || !strings.Contains(body, `"flush_interval":"100ms"`) || strings.Contains(body, "transport") || !strings.Contains(body, "keelson_canary") {
		t.Errorf("a flush interval alone keeps the transport and the canary: %s", body)
	}

	v.Tuning, v.Rules = tuning, []Rule{{Handler: Files{Sources: []FileSource{{Root: "/r"}}}}}
	tuned, _ := handleOf(t, v)
	v.Tuning = Tuning{}
	if plain, _ := handleOf(t, v); plain != tuned {
		t.Errorf("files are not proxied, tuning changes nothing:\n%s\n%s", tuned, plain)
	}
}
