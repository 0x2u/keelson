package proxy

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

// app is a vhost that sends everything to one upstream.
func app(id, host, upstream string) Vhost {
	return Vhost{ID: id, Hosts: []string{host}, Rules: []Rule{{Handler: Upstream{Address: upstream}}}}
}

func mustBuild(t *testing.T, d Desired) map[string]any {
	t.Helper()
	cfg, err := BuildConfig(d)
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestBuildConfigRoutesHostsToUpstreams(t *testing.T) {
	cfg := mustBuild(t, Desired{Vhosts: []Vhost{
		app("b", "b.example.com", "127.0.0.1:2"),
		{ID: "a", Hosts: []string{"a.example.com", "www.a.example.com"}, Rules: []Rule{{Handler: Upstream{Address: "127.0.0.1:1"}}}},
	}})
	b, _ := json.Marshal(cfg)

	var got struct {
		Apps struct {
			HTTP struct {
				Servers map[string]struct {
					Listen []string `json:"listen"`
					Routes []struct {
						Match []struct {
							Host []string `json:"host"`
						} `json:"match"`
						Handle []struct {
							Handler   string `json:"handler"`
							Upstreams []struct {
								Dial string `json:"dial"`
							} `json:"upstreams"`
						} `json:"handle"`
						Terminal bool `json:"terminal"`
					} `json:"routes"`
				} `json:"servers"`
			} `json:"http"`
			TLS json.RawMessage `json:"tls"`
		} `json:"apps"`
	}
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	// A JSON-configured Caddy server without "listen" binds no port at all.
	if l := got.Apps.HTTP.Servers["keelson"].Listen; len(l) != 1 || l[0] != ":443" {
		t.Errorf("the server must listen on :443, got %v", l)
	}
	routes := got.Apps.HTTP.Servers["keelson"].Routes
	if len(routes) != 2 {
		t.Fatalf("want 2 routes, got %s", b)
	}
	// Sorted by first host, whatever the input order.
	if routes[0].Match[0].Host[0] != "a.example.com" || routes[0].Match[0].Host[1] != "www.a.example.com" ||
		routes[0].Handle[0].Handler != "reverse_proxy" || routes[0].Handle[0].Upstreams[0].Dial != "127.0.0.1:1" || !routes[0].Terminal {
		t.Errorf("unexpected first route: %+v", routes[0])
	}
	if routes[1].Handle[0].Upstreams[0].Dial != "127.0.0.1:2" {
		t.Errorf("unexpected second route: %+v", routes[1])
	}
	if got.Apps.TLS != nil {
		t.Errorf("no TLS automation expected by default: %s", got.Apps.TLS)
	}
}

func TestBuildConfigIsDeterministicAndDoesNotReorderItsInput(t *testing.T) {
	in := []Vhost{app("z", "z.example.com", "z:1"), app("a", "a.example.com", "a:1")}
	first, _ := json.Marshal(mustBuild(t, Desired{Vhosts: in}))
	second, _ := json.Marshal(mustBuild(t, Desired{Vhosts: in}))
	if string(first) != string(second) {
		t.Error("equal inputs must give identical configuration")
	}
	if in[0].Hosts[0] != "z.example.com" {
		t.Error("the caller's slice must not be reordered")
	}
}

func TestBuildConfigWithNoVhostsIsAValidEmptyServer(t *testing.T) {
	b, _ := json.Marshal(mustBuild(t, Desired{}))
	if !strings.Contains(string(b), `"routes":[]`) {
		t.Errorf("an empty vhost list must serialize as [], not null: %s", b)
	}
}

func TestBuildConfigRefusesWhatCannotBeServed(t *testing.T) {
	up := Rule{Handler: Upstream{Address: "127.0.0.1:1"}}
	for name, d := range map[string]Desired{
		"no host":             {Vhosts: []Vhost{{ID: "a", Rules: []Rule{up}}}},
		"no rule":             {Vhosts: []Vhost{{ID: "a", Hosts: []string{"a.example.com"}}}},
		"no handler":          {Vhosts: []Vhost{{ID: "a", Hosts: []string{"a.example.com"}, Rules: []Rule{{PathPrefix: "/x"}}}}},
		"upstream no address": {Vhosts: []Vhost{{ID: "a", Hosts: []string{"a.example.com"}, Rules: []Rule{{Handler: Upstream{}}}}}},
		"files no source":     {Vhosts: []Vhost{{ID: "a", Hosts: []string{"a.example.com"}, Rules: []Rule{{Handler: Files{}}}}}},
		"file source no root": {Vhosts: []Vhost{{ID: "a", Hosts: []string{"a.example.com"}, Rules: []Rule{{Handler: Files{Sources: []FileSource{{}}}}}}}},
		"redirect no target":  {Vhosts: []Vhost{{ID: "a", Hosts: []string{"a.example.com"}, Rules: []Rule{{Handler: Redirect{}}}}}},
		"proxy not a url":     {Vhosts: []Vhost{{ID: "a", Hosts: []string{"a.example.com"}, Rules: []Rule{{Handler: Proxy{URL: "ftp://x:1"}}}}}},
		"proxy no host":       {Vhosts: []Vhost{{ID: "a", Hosts: []string{"a.example.com"}, Rules: []Rule{{Handler: Proxy{URL: "http://"}}}}}},
		"unknown certificate": {Vhosts: []Vhost{{ID: "a", Hosts: []string{"a.example.com"}, Certificate: "origin", Rules: []Rule{up}}}},
		"one bad among good":  {Vhosts: []Vhost{app("ok", "ok.example.com", "x:1"), {ID: "bad", Hosts: []string{"b.example.com"}}}},
	} {
		if _, err := BuildConfig(d); err == nil {
			t.Errorf("%s: must be refused", name)
		}
	}
	// Apply refuses it too, before talking to Caddy.
	if err := New().Apply(context.Background(), Desired{Platform: Platform{Admin: "http://127.0.0.1:1"}, Vhosts: []Vhost{{ID: "a"}}}); err == nil || strings.Contains(err.Error(), "admin API") {
		t.Errorf("an invalid description is refused before any request: %v", err)
	}
}

func TestBuildConfigIssuers(t *testing.T) {
	cfg := func(p Platform) string {
		b, _ := json.Marshal(mustBuild(t, Desired{Platform: p}))
		return string(b)
	}
	if internal := cfg(Platform{TLS: "internal"}); !strings.Contains(internal, `"module":"internal"`) {
		t.Errorf("internal CA not configured: %s", internal)
	}
	if acme := cfg(Platform{ACMEEmail: "ops@example.com"}); !strings.Contains(acme, `"module":"acme"`) || !strings.Contains(acme, "ops@example.com") {
		t.Errorf("ACME contact not configured: %s", acme)
	}
	if both := cfg(Platform{TLS: "internal", ACMEEmail: "ops@example.com"}); strings.Contains(both, "acme") {
		t.Errorf("internal must win over ACME: %s", both)
	}
}

func TestBuildConfigLoadsTheGivenCertificatesAndKeepsTheIssuer(t *testing.T) {
	p := Platform{
		ACMEEmail: "ops@example.com",
		Certificates: []Certificate{
			{Name: "a", CertFile: "/etc/ssl/a.pem", KeyFile: "/etc/ssl/a.key"},
			{CertFile: "/etc/ssl/b.pem", KeyFile: "/etc/ssl/b.key"},
		},
	}
	b, _ := json.Marshal(mustBuild(t, Desired{Platform: p}))
	var got struct {
		Apps struct {
			TLS struct {
				Certificates struct {
					LoadFiles []map[string]any `json:"load_files"`
				} `json:"certificates"`
				Automation map[string]any `json:"automation"`
			} `json:"tls"`
		} `json:"apps"`
	}
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	files := got.Apps.TLS.Certificates.LoadFiles
	if len(files) != 2 || files[0]["certificate"] != "/etc/ssl/a.pem" || files[1]["key"] != "/etc/ssl/b.key" {
		t.Errorf("certificates not loaded in order: %s", b)
	}
	if tags, _ := json.Marshal(files[0]["tags"]); string(tags) != `["a"]` {
		t.Errorf("a named certificate is loaded with its name as a tag: %v", files[0])
	}
	if _, ok := files[1]["tags"]; ok {
		t.Errorf("an unnamed certificate has no tag: %v", files[1])
	}
	if got.Apps.TLS.Automation == nil {
		t.Errorf("the issuer must survive next to the certificates: %s", b)
	}
	none, _ := json.Marshal(mustBuild(t, Desired{}))
	if strings.Contains(string(none), `"tls"`) {
		t.Errorf("no tls app when nothing is configured: %s", none)
	}
}

func TestBuildConfigWritesAnAccessLogOnlyWhenAsked(t *testing.T) {
	b, _ := json.Marshal(mustBuild(t, Desired{Platform: Platform{AccessLog: "/data/access.log"}}))
	var got struct {
		Apps struct {
			HTTP struct {
				Servers map[string]struct {
					Logs map[string]string `json:"logs"`
				} `json:"servers"`
			} `json:"http"`
		} `json:"apps"`
		Logging struct {
			Logs map[string]struct {
				Writer  map[string]string `json:"writer"`
				Encoder map[string]string `json:"encoder"`
				Include []string          `json:"include"`
				Exclude []string          `json:"exclude"`
			} `json:"logs"`
		} `json:"logging"`
	}
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	name := got.Apps.HTTP.Servers["keelson"].Logs["default_logger_name"]
	if d := got.Logging.Logs["default"]; !slices.Equal(d.Exclude, []string{"admin.api", "http.log.access." + name}) {
		t.Errorf("Caddy's default logger must take neither the access entries nor the admin API's: %s", b)
	}
	l, ok := got.Logging.Logs[name]
	if name == "" || !ok || l.Writer["output"] != "file" || l.Writer["filename"] != "/data/access.log" || l.Encoder["format"] != "json" || len(l.Include) != 1 || l.Include[0] != "http.log.access."+name {
		t.Errorf("the server must name a logger that writes JSON lines to the file, and only collect that server's entries: %s", b)
	}
	none, _ := json.Marshal(mustBuild(t, Desired{}))
	if strings.Contains(string(none), `"access"`) || strings.Contains(string(none), `"default_logger_name"`) {
		t.Errorf("no access log unless asked: %s", none)
	}
	if !strings.Contains(string(none), `"logging":{"logs":{"default":{"exclude":["admin.api"]}}}`) {
		t.Errorf("the admin API's requests (the agent's drift reads) must stay out of Caddy's own log: %s", none)
	}
}

func TestApplyPostsTheConfigurationToLoad(t *testing.T) {
	var method, path, ctype string
	var body []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path, ctype = r.Method, r.URL.Path, r.Header.Get("Content-Type")
		body, _ = io.ReadAll(r.Body)
	}))
	defer srv.Close()

	d := Desired{Platform: Platform{Admin: srv.URL + "/"}, Vhosts: []Vhost{app("a", "a.example.com", "127.0.0.1:1")}}
	if err := New().Apply(context.Background(), d); err != nil {
		t.Fatal(err)
	}
	if method != "POST" || path != "/load" || ctype != "application/json" || !strings.Contains(string(body), "127.0.0.1:1") {
		t.Errorf("unexpected request: %s %s %s %s", method, path, ctype, body)
	}
}

func TestApplyReportsCaddyErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(400)
		io.WriteString(w, "loading config: invalid host")
	}))
	defer srv.Close()
	err := New().Apply(context.Background(), Desired{Platform: Platform{Admin: srv.URL}})
	if err == nil || !strings.Contains(err.Error(), "invalid host") {
		t.Errorf("want Caddy's message, got %v", err)
	}

	srv.Close()
	if err := New().Apply(context.Background(), Desired{Platform: Platform{Admin: srv.URL}}); err == nil {
		t.Error("an unreachable admin API must be an error")
	}
}

func TestTheAdminAPIDefaultsToTheLocalOne(t *testing.T) {
	if got := (Platform{}).admin(); got != DefaultAdmin {
		t.Errorf("admin = %q", got)
	}
	if got := (Platform{Admin: "http://caddy:2019/"}).admin(); got != "http://caddy:2019" {
		t.Errorf("admin = %q", got)
	}
}
