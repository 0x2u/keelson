package proxy

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// server returns the generated keelson server as plain data.
func server(t *testing.T, d Desired) map[string]any {
	t.Helper()
	b, err := json.Marshal(mustBuild(t, d))
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m["apps"].(map[string]any)["http"].(map[string]any)["servers"].(map[string]any)["keelson"].(map[string]any)
}

func compact(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func staticVhost() Vhost {
	return Vhost{
		ID: "www", Hosts: []string{"www.example.com"},
		Headers: map[string]string{"X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff"},
		Rules: []Rule{{Handler: Files{Sources: []FileSource{{
			Root: "/srv/www", NotFound: "404.html", Immutable: []string{"/_next/static/*"},
		}}}}},
	}
}

// handlersOf is the handler chain of the first vhost.
func handlersOf(t *testing.T, srv map[string]any) []any {
	t.Helper()
	return srv["routes"].([]any)[0].(map[string]any)["handle"].([]any)
}

func TestConfigOfAPlainUpstreamIsExactlyWhatItWas(t *testing.T) {
	got, _ := json.Marshal(mustBuild(t, Desired{Vhosts: []Vhost{app("a", "a.example.com", "127.0.0.1:1")}}))
	want := `{"apps":{"http":{"grace_period":"1h","servers":{"keelson":{"listen":[":443"],"routes":[{"handle":[{"handler":"reverse_proxy","load_balancing":{"try_duration":"10s","try_interval":"250ms"},"stream_close_delay":"24h","upstreams":[{"dial":"127.0.0.1:1"}]}],"match":[{"host":["a.example.com"]}],"terminal":true}]}}}},"logging":{"logs":{"default":{"exclude":["admin.api"]}}}}`
	if string(got) != want {
		t.Errorf("an upstream-only configuration changed:\n got %s\nwant %s", got, want)
	}
}

func TestFilesVhostRoute(t *testing.T) {
	srv := server(t, Desired{Vhosts: []Vhost{staticVhost()}})
	routes := srv["routes"].([]any)
	if len(routes) != 1 {
		t.Fatalf("want one route: %s", compact(srv))
	}
	r := routes[0].(map[string]any)
	if compact(r["match"]) != `[{"host":["www.example.com"]}]` || r["terminal"] != true {
		t.Errorf("a vhost is a terminal route of its hosts: %s", compact(r))
	}
	handle := r["handle"].([]any)
	if len(handle) != 2 {
		t.Fatalf("want the headers, then the files: %s", compact(handle))
	}
	if got := compact(handle[0]); got != `{"handler":"headers","response":{"deferred":true,"set":{"X-Content-Type-Options":["nosniff"],"X-Frame-Options":["DENY"]}}}` {
		t.Errorf("the headers of the vhost come first: %s", got)
	}
	sub := handle[1].(map[string]any)
	if sub["handler"] != "subroute" {
		t.Fatalf("files are a subroute: %s", compact(sub))
	}
	inner := sub["routes"].([]any)
	if len(inner) != 4 {
		t.Fatalf("want what every answer gets, immutable, try_files, file_server: %s", compact(inner))
	}
	if got := compact(inner[0]); !strings.Contains(got, `"Cache-Control":["public, max-age=0, must-revalidate"]`) || !strings.Contains(got, `"handler":"encode"`) || strings.Contains(got, `"terminal"`) {
		t.Errorf("every file is compressed and revalidated: %s", got)
	}
	inner = inner[1:]
	const tryFiles = `"try_files":["{http.request.uri.path}","{http.request.uri.path}.html","{http.request.uri.path}/"]`
	for i, want := range []string{
		`"match":[{"file":{"root":"/srv/www","try_files":["{http.request.uri.path}"]},"path":["/_next/static/*"]}]`,
		`"match":[{"file":{"root":"/srv/www",` + tryFiles,
		`{"handler":"file_server","index_names":["index.html"],"root":"/srv/www"}`,
	} {
		if got := compact(inner[i]); !strings.Contains(got, want) {
			t.Errorf("inner route %d: want %s in %s", i, want, got)
		}
	}
	if got := compact(inner[0]); !strings.Contains(got, `"Cache-Control":["public, max-age=31536000, immutable"]`) || strings.Contains(got, `"terminal"`) {
		t.Errorf("immutable cache control is set and the next route still serves: %s", got)
	}
	if got := compact(inner[1]); !strings.Contains(got, `"uri":"{http.matchers.file.relative}"`) || !strings.Contains(got, `"terminal":true`) {
		t.Errorf("try_files rewrite missing: %s", got)
	}
	// The 404 page is served from the error routes, which keeps the status.
	errs := compact(srv["errors"])
	for _, want := range []string{`"host":["www.example.com"]`, `{http.error.status_code} == 404`, `"uri":"/404.html"`, `"handler":"file_server"`, `"X-Frame-Options":["DENY"]`} {
		if !strings.Contains(errs, want) {
			t.Errorf("error routes: want %s in %s", want, errs)
		}
	}
}

func TestFilesWithoutNotFoundOrExtrasHaveNoErrorRoutesNorExtraRoutes(t *testing.T) {
	v := Vhost{ID: "a", Hosts: []string{"a.example.com"}, Rules: []Rule{{Handler: Files{Sources: []FileSource{{Root: "/srv/a", Immutable: []string{}}}}}}}
	srv := server(t, Desired{Vhosts: []Vhost{v}})
	if _, ok := srv["errors"]; ok {
		t.Errorf("no not_found, no error routes: %s", compact(srv))
	}
	inner := handlersOf(t, srv)[0].(map[string]any)["routes"].([]any)
	if len(inner) != 3 {
		t.Errorf("only what every answer gets, try_files and file_server expected: %s", compact(inner))
	}
}

func TestAFileSourceTakesItsIndexAndTryFiles(t *testing.T) {
	v := Vhost{ID: "spa", Hosts: []string{"spa.example.com"}, Rules: []Rule{{Handler: Files{Sources: []FileSource{{
		Root: "/srv/spa", Index: "home.htm", TryFiles: []string{"{path}", "/home.htm"},
	}}}}}}
	got := compact(handlersOf(t, server(t, Desired{Vhosts: []Vhost{v}})))
	for _, want := range []string{`"try_files":["{http.request.uri.path}","/home.htm"]`, `"index_names":["home.htm"]`} {
		if !strings.Contains(got, want) {
			t.Errorf("want %s in %s", want, got)
		}
	}
}

func TestSeveralFileSourcesAreTriedInOrderThenTheLastAnswers(t *testing.T) {
	v := Vhost{ID: "site", Hosts: []string{"a.example.com"}, Rules: []Rule{{Handler: Files{Sources: []FileSource{
		{Root: "/srv/one", NotFound: "ignored.html", Immutable: []string{"/one/*"}},
		{Root: "/srv/two", NotFound: "404.html", Immutable: []string{}},
	}}}}}
	srv := server(t, Desired{Vhosts: []Vhost{v}})
	inner := handlersOf(t, srv)[0].(map[string]any)["routes"].([]any)[1:] // the first is for every answer
	// One directory route per source, then per source its immutable route (when it has one) and its route, then the last
	// source's file server.
	if len(inner) != 2+3+1 {
		t.Fatalf("unexpected routes: %s", compact(inner))
	}
	var roots []string
	for _, r := range inner {
		m := r.(map[string]any)
		match, ok := m["match"].([]any)
		if !ok {
			roots = append(roots, "fallback:"+r.(map[string]any)["handle"].([]any)[0].(map[string]any)["root"].(string))
			continue
		}
		file := match[0].(map[string]any)["file"].(map[string]any)
		kind := "serve"
		if _, ok := match[0].(map[string]any)["path"]; ok {
			kind = "dir-or-immutable"
		}
		roots = append(roots, kind+":"+file["root"].(string))
	}
	want := "dir-or-immutable:/srv/one dir-or-immutable:/srv/two dir-or-immutable:/srv/one serve:/srv/one serve:/srv/two fallback:/srv/two"
	if got := strings.Join(roots, " "); got != want {
		t.Errorf("order of the routes:\n got %s\nwant %s", got, want)
	}
	// Each source's file matcher keeps its own root: the Caddyfile adapter merged them, JSON does not.
	if !strings.Contains(compact(inner[3]), `"root":"/srv/one"`) || strings.Contains(compact(inner[3]), "/srv/two") {
		t.Errorf("the first source serves from its own root only: %s", compact(inner[3]))
	}
	// Only the last source's page answers a 404.
	if errs := compact(srv["errors"]); !strings.Contains(errs, `"uri":"/404.html"`) || strings.Contains(errs, "ignored.html") {
		t.Errorf("the not found page is the last source's: %s", errs)
	}

	// A single source needs no directory route: the file matcher already handles its directories.
	one := Vhost{ID: "one", Hosts: []string{"b.example.com"}, Rules: []Rule{{Handler: Files{Sources: []FileSource{{Root: "/srv/one"}}}}}}
	if n := len(handlersOf(t, server(t, Desired{Vhosts: []Vhost{one}}))[0].(map[string]any)["routes"].([]any)); n != 4 {
		t.Errorf("a single source has what every answer gets, what is immutable, its route and its file server: %d routes", n)
	}
}

func TestUpstreamVhostRoute(t *testing.T) {
	v := Vhost{ID: "k", Hosts: []string{"keelson.example.com"}, Headers: map[string]string{"X-Robots-Tag": "noindex"}, Rules: []Rule{{Handler: Upstream{Address: "127.0.0.1:3100"}}}}
	got := compact(server(t, Desired{Vhosts: []Vhost{v}})["routes"])
	want := `[{"handle":[{"handler":"headers","response":{"deferred":true,"set":{"X-Robots-Tag":["noindex"]}}},{"handler":"reverse_proxy","load_balancing":{"try_duration":"10s","try_interval":"250ms"},"stream_close_delay":"24h","upstreams":[{"dial":"127.0.0.1:3100"}]}],"match":[{"host":["keelson.example.com"]}],"terminal":true}]`
	if got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
}

func TestProxyVhostRoute(t *testing.T) {
	for url, want := range map[string]string{
		"http://10.0.0.5:8080":      `{"handler":"reverse_proxy","stream_close_delay":"24h","upstreams":[{"dial":"10.0.0.5:8080"}]}`,
		"http://example.org":        `{"handler":"reverse_proxy","stream_close_delay":"24h","upstreams":[{"dial":"example.org:80"}]}`,
		"https://example.org":       `{"handler":"reverse_proxy","stream_close_delay":"24h","transport":{"protocol":"http","tls":{}},"upstreams":[{"dial":"example.org:443"}]}`,
		"https://example.org:8443/": `{"handler":"reverse_proxy","stream_close_delay":"24h","transport":{"protocol":"http","tls":{}},"upstreams":[{"dial":"example.org:8443"}]}`,
		"http://[::1]:9000":         `{"handler":"reverse_proxy","stream_close_delay":"24h","upstreams":[{"dial":"[::1]:9000"}]}`,
	} {
		v := Vhost{ID: "p", Hosts: []string{"p.example.com"}, Rules: []Rule{{Handler: Proxy{URL: url}}}}
		if got := compact(handlersOf(t, server(t, Desired{Vhosts: []Vhost{v}}))); got != "["+want+"]" {
			t.Errorf("%s:\n got %s\nwant %s", url, got, want)
		}
	}
}

func TestRedirectVhostRoute(t *testing.T) {
	v := Vhost{ID: "r", Hosts: []string{"example.com", "www.example.org"}, Rules: []Rule{{Handler: Redirect{To: "https://www.example.com{uri}", Code: 308}}}}
	got := compact(server(t, Desired{Vhosts: []Vhost{v}})["routes"])
	want := `[{"handle":[{"handler":"static_response","headers":{"Location":["https://www.example.com{http.request.uri}"]},"status_code":308}],"match":[{"host":["example.com","www.example.org"]}],"terminal":true}]`
	if got != want {
		t.Errorf("got %s\nwant %s", got, want)
	}
	for in, out := range map[string]string{
		"https://x{path}?{query}": "https://x{http.request.uri.path}?{http.request.uri.query}",
		"https://{host}/x":        "https://{http.request.host}/x",
	} {
		if got := redirectTarget(in); got != out {
			t.Errorf("redirectTarget(%q) = %q", in, got)
		}
	}
	v.Rules[0].Handler = Redirect{To: "https://x"}
	if got := compact(handlersOf(t, server(t, Desired{Vhosts: []Vhost{v}}))); !strings.Contains(got, `"status_code":301`) {
		t.Errorf("a redirect without a code is a 301: %s", got)
	}
}

// A service that is down answers its hosts itself: no upstream, a 503 and a text, never a reverse proxy to a port
// nobody listens on.
func TestDownAnswers503InsteadOfProxying(t *testing.T) {
	srv := server(t, Desired{Vhosts: []Vhost{
		app("live", "live.example.com", "127.0.0.1:1"),
		{ID: "off", Hosts: []string{"off.example.com", "www.off.example.com"}, Rules: []Rule{{Handler: Down{}}}},
	}})
	routes := srv["routes"].([]any)
	live, off := routes[0].(map[string]any), routes[1].(map[string]any) // sorted by host
	if compact(live["handle"]) != `[{"handler":"reverse_proxy","load_balancing":{"try_duration":"10s","try_interval":"250ms"},"stream_close_delay":"24h","upstreams":[{"dial":"127.0.0.1:1"}]}]` {
		t.Errorf("a service that runs is proxied: %s", compact(live))
	}
	h := off["handle"].([]any)
	if len(h) != 1 || h[0].(map[string]any)["handler"] != "static_response" || h[0].(map[string]any)["status_code"] != float64(503) ||
		h[0].(map[string]any)["body"] != DownBody || h[0].(map[string]any)["upstreams"] != nil {
		t.Errorf("a down service answers 503 and proxies nothing: %s", compact(h))
	}
	if got := compact(off["match"]); got != `[{"host":["off.example.com","www.off.example.com"]}]` {
		t.Errorf("every host of the service answers: %s", got)
	}
}

func TestAllowAnswers403ToClientsOutsideTheRangesBeforeAnythingElse(t *testing.T) {
	v := app("a", "a.example.com", "127.0.0.1:1")
	v.Headers = map[string]string{"X-A": "1"}
	v.Allow = []string{"10.0.0.0/8", "192.0.2.7"}
	h := handlersOf(t, server(t, Desired{Vhosts: []Vhost{v}}))
	if len(h) != 3 {
		t.Fatalf("headers, guard, upstream: %s", compact(h))
	}
	const guard = `{"handler":"subroute","routes":[{"handle":[{"body":"Forbidden","handler":"static_response","headers":{"Content-Type":["text/plain; charset=utf-8"]},"status_code":403}],"match":[{"not":[{"client_ip":{"ranges":["10.0.0.0/8","192.0.2.7"]}}]}],"terminal":true}]}`
	if compact(h[1]) != guard {
		t.Errorf("guard:\n got %s\nwant %s", compact(h[1]), guard)
	}
	if h[2].(map[string]any)["handler"] != "reverse_proxy" {
		t.Errorf("the upstream follows the guard: %s", compact(h[2]))
	}
	v.Allow = nil
	if strings.Contains(compact(server(t, Desired{Vhosts: []Vhost{v}})), "client_ip") {
		t.Error("no allow list, no guard")
	}
}

func TestRulesAreTriedInOrderWithPathPrefixes(t *testing.T) {
	v := Vhost{ID: "shop", Hosts: []string{"shop.example.com"}, Rules: []Rule{
		{PathPrefix: "/api/*", Handler: Upstream{Address: "127.0.0.1:1"}},
		{PathPrefix: "/legacy/", Handler: Redirect{To: "https://old.example.com{uri}", Code: 302}},
		{Handler: Files{Sources: []FileSource{{Root: "/srv/web"}}}},
		{PathPrefix: "/unreachable", Handler: Down{}}, // after the default rule
	}}
	h := handlersOf(t, server(t, Desired{Vhosts: []Vhost{v}}))
	if len(h) != 1 {
		t.Fatalf("rules are one subroute: %s", compact(h))
	}
	rules := h[0].(map[string]any)["routes"].([]any)
	if len(rules) != 3 {
		t.Fatalf("api, legacy and the default rule; nothing after it: %s", compact(rules))
	}
	if got := compact(rules[0].(map[string]any)["match"]); got != `[{"path":["/api","/api/*"]}]` {
		t.Errorf("a prefix matches the path and what is below it: %s", got)
	}
	if got := compact(rules[1].(map[string]any)["match"]); got != `[{"path":["/legacy","/legacy/*"]}]` {
		t.Errorf("a trailing slash is the same as none: %s", got)
	}
	if _, ok := rules[2].(map[string]any)["match"]; ok {
		t.Errorf("the default rule matches everything: %s", compact(rules[2]))
	}
	for i, r := range rules {
		if r.(map[string]any)["terminal"] != true {
			t.Errorf("rule %d must stop the evaluation: first match wins", i)
		}
	}
	if !strings.Contains(compact(rules[0]), `"reverse_proxy"`) || !strings.Contains(compact(rules[2]), `"file_server"`) {
		t.Errorf("each rule keeps its handler: %s", compact(rules))
	}

	// No default rule: what no rule matches is a 404 raised as an error, so that it is not an empty 200.
	v.Rules = v.Rules[:2]
	rules = handlersOf(t, server(t, Desired{Vhosts: []Vhost{v}}))[0].(map[string]any)["routes"].([]any)
	if last := compact(rules[len(rules)-1]); last != `{"handle":[{"handler":"error","status_code":404}]}` {
		t.Errorf("without a default rule the last route is a 404: %s", last)
	}

	// A single rule that is not the default one is still a rule: the rest is a 404.
	v.Rules = v.Rules[:1]
	if got := compact(handlersOf(t, server(t, Desired{Vhosts: []Vhost{v}}))); !strings.Contains(got, `"handler":"error"`) || !strings.Contains(got, `"path":["/api","/api/*"]`) {
		t.Errorf("a lone path rule matches by its path only: %s", got)
	}
}

func TestEachFilesRuleHasItsOwnNotFoundPage(t *testing.T) {
	v := Vhost{ID: "site", Hosts: []string{"a.example.com"}, Headers: map[string]string{"X-A": "1"}, Rules: []Rule{
		{PathPrefix: "/docs", Handler: Files{Sources: []FileSource{{Root: "/srv/docs", NotFound: "docs-404.html"}}}},
		{Handler: Files{Sources: []FileSource{{Root: "/srv/web", NotFound: "404.html"}}}},
	}}
	errs := server(t, Desired{Vhosts: []Vhost{v}})["errors"].(map[string]any)["routes"].([]any)
	if len(errs) != 3 {
		t.Fatalf("the headers of the vhost, then one error route per rule that has a page: %s", compact(errs))
	}
	first, second := compact(errs[1]), compact(errs[2])
	if !strings.Contains(first, `"path":["/docs","/docs/*"]`) || !strings.Contains(first, `"uri":"/docs-404.html"`) || !strings.Contains(first, `"root":"/srv/docs"`) || !strings.Contains(first, `"X-A":["1"]`) {
		t.Errorf("the docs page is for /docs only: %s", first)
	}
	if strings.Contains(second, `"path"`) || !strings.Contains(second, `"uri":"/404.html"`) || !strings.Contains(second, `"root":"/srv/web"`) {
		t.Errorf("the default rule's page is for everything else, and comes after: %s", second)
	}
}

func TestExactHostsComeBeforeWildcards(t *testing.T) {
	d := Desired{Vhosts: []Vhost{
		app("wide", "*.example.com", "127.0.0.1:1"),
		app("narrow", "*.eu.example.com", "127.0.0.1:2"),
		app("exact", "www.example.com", "127.0.0.1:3"),
		{ID: "mixed", Hosts: []string{"example.com", "*.shop.example.com"}, Rules: []Rule{{Handler: Upstream{Address: "127.0.0.1:4"}}}},
		app("other", "a.example.org", "127.0.0.1:5"),
	}}
	var hosts []string
	for _, r := range server(t, d)["routes"].([]any) {
		hosts = append(hosts, r.(map[string]any)["match"].([]any)[0].(map[string]any)["host"].([]any)[0].(string))
	}
	// Vhosts without a wildcard first (by host), then the others, the narrower wildcards before the wider (and by host
	// among equals): Caddy takes the first route that matches, so a wildcard in front would hide an exact host.
	if got, want := strings.Join(hosts, " "), "a.example.org www.example.com *.eu.example.com example.com *.example.com"; got != want {
		t.Errorf("order of the hosts:\n got %s\nwant %s", got, want)
	}
}

func TestVhostsShareOneSortedRouteList(t *testing.T) {
	d := Desired{Vhosts: []Vhost{
		app("z", "z.example.com", "127.0.0.1:9"),
		staticVhost(),
		{ID: "b", Hosts: []string{"b.example.com"}, Rules: []Rule{{Handler: Redirect{To: "https://x.example.com", Code: 301}}}},
		app("m", "m.example.com", "127.0.0.1:1"),
		app("a", "a.example.com", "127.0.0.1:2"),
	}}
	var hosts []string
	for _, r := range server(t, d)["routes"].([]any) {
		hosts = append(hosts, r.(map[string]any)["match"].([]any)[0].(map[string]any)["host"].([]any)[0].(string))
	}
	if got := strings.Join(hosts, " "); got != "a.example.com b.example.com m.example.com www.example.com z.example.com" {
		t.Errorf("routes must be sorted by host whatever their kind: %s", got)
	}

	first, _ := json.Marshal(mustBuild(t, d))
	for range 20 {
		again, _ := json.Marshal(mustBuild(t, d))
		if string(first) != string(again) {
			t.Fatal("equal inputs must give identical configuration, headers maps included")
		}
	}
	if d.Vhosts[0].Hosts[0] != "z.example.com" {
		t.Error("the caller's vhosts must not be reordered")
	}
}

func TestTrustedProxiesSetTheServerAndTheForwardedFor(t *testing.T) {
	p := Platform{TrustedProxies: []string{"173.245.48.0/20", "2400:cb00::/32"}, ClientIPHeader: "CF-Connecting-IP"}
	vhosts := []Vhost{
		app("a", "a.example.com", "127.0.0.1:1"),
		{ID: "p", Hosts: []string{"p.example.com"}, Rules: []Rule{{Handler: Proxy{URL: "http://127.0.0.1:3100"}}}},
		{ID: "c", Hosts: []string{"c.example.com"}, Rules: []Rule{{Handler: Upstream{Address: "127.0.0.1:1", Canary: &Canary{Upstream: "127.0.0.1:2", Percent: 10, Key: "k"}}}}},
	}
	srv := server(t, Desired{Platform: p, Vhosts: vhosts})
	if got := compact(srv["trusted_proxies"]); got != `{"ranges":["173.245.48.0/20","2400:cb00::/32"],"source":"static"}` {
		t.Errorf("trusted_proxies = %s", got)
	}
	if got := compact(srv["client_ip_headers"]); got != `["CF-Connecting-IP"]` {
		t.Errorf("client_ip_headers = %s", got)
	}
	const xff = `"headers":{"request":{"set":{"X-Forwarded-For":["{http.vars.client_ip}"]}}}`
	for _, r := range srv["routes"].([]any) {
		if got := compact(r); !strings.Contains(got, xff) {
			t.Errorf("every reverse proxy must overwrite X-Forwarded-For with the client address: %s", got)
		}
	}

	p.ClientIPHeader = ""
	srv = server(t, Desired{Platform: p})
	if _, ok := srv["client_ip_headers"]; ok {
		t.Errorf("no client_ip_header, no client_ip_headers: %s", compact(srv))
	}
	srv = server(t, Desired{Vhosts: vhosts})
	if _, ok := srv["trusted_proxies"]; ok || strings.Contains(compact(srv), "X-Forwarded-For") {
		t.Errorf("without trusted proxies Caddy's defaults stand: %s", compact(srv))
	}
}

func TestAVhostThatNamesACertificateIsBoundToItByTagAndNoAuthorityIsAsked(t *testing.T) {
	p := Platform{Certificates: []Certificate{{Name: "origin", CertFile: "/c/o.pem", KeyFile: "/c/o.key"}}}
	vhosts := []Vhost{
		app("a", "a.example.com", "127.0.0.1:1"),
		{ID: "b", Hosts: []string{"b.example.com", "*.b.example.com"}, Certificate: "origin", Rules: []Rule{{Handler: Upstream{Address: "127.0.0.1:2"}}}},
	}
	srv := server(t, Desired{Platform: p, Vhosts: vhosts})
	if got := compact(srv["tls_connection_policies"]); got != `[{"certificate_selection":{"any_tag":["origin"]},"match":{"sni":["b.example.com","*.b.example.com"]}},{}]` {
		t.Errorf("policies: the vhost's hosts pick the tag, every other host the default: %s", got)
	}
	if got := compact(srv["automatic_https"]); got != `{"skip_certificates":["b.example.com","*.b.example.com"]}` {
		t.Errorf("no certificate is obtained for a host that is given one: %s", got)
	}
	srv = server(t, Desired{Platform: p, Vhosts: vhosts[:1]})
	if _, ok := srv["tls_connection_policies"]; ok {
		t.Errorf("no vhost names a certificate, no policy: %s", compact(srv))
	}
	if _, ok := srv["automatic_https"]; ok {
		t.Errorf("no vhost names a certificate, automatic HTTPS stands: %s", compact(srv))
	}
}

func TestApplyPostsEveryVhost(t *testing.T) {
	var body []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { body, _ = io.ReadAll(r.Body) }))
	defer srv.Close()
	d := Desired{Platform: Platform{Admin: srv.URL}, Vhosts: []Vhost{
		app("a", "a.example.com", "127.0.0.1:1"),
		{ID: "s", Hosts: []string{"s.example.com"}, Rules: []Rule{{Handler: Proxy{URL: "http://127.0.0.1:3100"}}}},
	}}
	if err := New().Apply(context.Background(), d); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"127.0.0.1:1", "127.0.0.1:3100", "a.example.com", "s.example.com"} {
		if !strings.Contains(string(body), want) {
			t.Errorf("the applied configuration must contain %s: %s", want, body)
		}
	}
}

// A file server (or a reverse proxy) that fails returns its error instead of writing a response, so the deferred headers of the
// route never run: a 404 went out without the nosniff and cache headers of its site. The error routes set them at once.
func TestErrorRoutesCarryTheHeadersOfTheVhost(t *testing.T) {
	withHeaders := Vhost{Hosts: []string{"site.example.com"}, Headers: map[string]string{"X-Content-Type-Options": "nosniff"},
		Rules: []Rule{{Handler: Files{Sources: []FileSource{{Root: "/srv/site"}}}}}}
	bare := Vhost{Hosts: []string{"plain.example.com"}, Rules: []Rule{{Handler: Files{Sources: []FileSource{{Root: "/srv/plain"}}}}}}
	got := compact(errorRoutes([]Vhost{withHeaders, bare}))
	want := `[{"handle":[{"handler":"headers","response":{"set":{"X-Content-Type-Options":["nosniff"]}}}],"match":[{"host":["site.example.com"]}]}]`
	if got != want {
		t.Errorf("one route for the vhost that has headers, not terminal, not deferred, none for the other:\n got %s\nwant %s", got, want)
	}
}
