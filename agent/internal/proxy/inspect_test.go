package proxy

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

var inspectVhosts = []Vhost{app("web", "example.com", "127.0.0.1:3000")}

// roundTrip is what Caddy stores and gives back: the JSON it was given.
func roundTrip(v any) any {
	b, _ := json.Marshal(v)
	var out any
	_ = json.Unmarshal(b, &out)
	return out
}

func TestCaddyInspectComparesTheServedRoutesWithTheGeneratedOnes(t *testing.T) {
	serving := caddyServer(Desired{Vhosts: inspectVhosts})
	status := 200
	var path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.Method + " " + r.URL.Path
		w.WriteHeader(status)
		json.NewEncoder(w).Encode(serving)
	}))
	defer srv.Close()
	c := New()
	d := Desired{Platform: Platform{Admin: srv.URL}, Vhosts: inspectVhosts}

	got := c.Inspect(context.Background(), d)
	if got.Where != srv.URL || got.InSync == nil || !*got.InSync || !strings.Contains(got.Generated, `"dial": "127.0.0.1:3000"`) {
		t.Fatalf("unexpected inspection: %+v", got)
	}
	if path != "GET /config/apps/http/servers/keelson" {
		t.Errorf("inspection must only read the server: %q", path)
	}
	if len(got.Routes) != 1 || got.Routes[0].VhostID != "web" || got.Routes[0].Target != "127.0.0.1:3000" {
		t.Errorf("the inspection lists the routes: %+v", got.Routes)
	}
	// What a handover loads: the very document Apply would post, listener included.
	var full struct {
		Apps struct {
			HTTP struct {
				Servers map[string]struct {
					Listen []string `json:"listen"`
					Routes []any    `json:"routes"`
				} `json:"servers"`
			} `json:"http"`
		} `json:"apps"`
	}
	if err := json.Unmarshal([]byte(got.Config), &full); err != nil || len(full.Apps.HTTP.Servers["keelson"].Listen) == 0 || len(full.Apps.HTTP.Servers["keelson"].Routes) != len(inspectVhosts) {
		t.Errorf("config must be the whole document Apply loads: %v %q", err, got.Config)
	}
	if c.Drifted(context.Background(), d) {
		t.Error("what is served is what is generated: no drift")
	}

	serving = caddyServer(Desired{Vhosts: []Vhost{app("web", "example.com", "127.0.0.1:3001")}})
	if got := c.Inspect(context.Background(), d); got.InSync == nil || *got.InSync {
		t.Errorf("another upstream must be reported as different: %+v", got)
	}
	if !c.Drifted(context.Background(), d) {
		t.Error("another upstream is a drift")
	}

	status = 404 // Caddy has nothing of ours loaded
	serving = nil
	if got := c.Inspect(context.Background(), d); got.InSync == nil || *got.InSync {
		t.Errorf("an empty Caddy differs from routes that should be there: %+v", got)
	}
	empty := Desired{Platform: d.Platform}
	if got := c.Inspect(context.Background(), empty); got.InSync == nil || !*got.InSync {
		t.Errorf("no vhosts and nothing loaded agree: %+v", got)
	}

	srv.Close()
	if got := c.Inspect(context.Background(), d); got.InSync != nil || got.LiveError == "" {
		t.Errorf("an unreachable admin API is unknown, not different: %+v", got)
	}
	if c.Drifted(context.Background(), d) {
		t.Error("what cannot be read has not drifted")
	}
}

func TestCaddyInspectOfAnInvalidDescriptionIsUnknownWithTheReason(t *testing.T) {
	got := New().Inspect(context.Background(), Desired{Vhosts: []Vhost{{ID: "broken", Hosts: []string{"a.example.com"}}}})
	if got.InSync != nil || !strings.Contains(got.LiveError, "broken") || got.Generated != "" {
		t.Errorf("an invalid description cannot be compared: %+v", got)
	}
}

// What the agent pushes and what it reads back must agree for every kind of handler, or the reconciler would see a drift
// at every tick and push the configuration again. Caddy stores the JSON it was given, which the test stands in for by a
// round trip through JSON.
func TestCaddyInspectSeesNoDriftForAnyKindOfVhost(t *testing.T) {
	everything := Desired{
		Platform: Platform{
			TrustedProxies: []string{"10.0.0.0/8"}, AccessLog: "/data/access.log",
			Certificates: []Certificate{{Name: "origin", CertFile: "/c/o.pem", KeyFile: "/c/o.key"}},
		},
		Vhosts: []Vhost{
			staticVhost(),
			app("web", "example.com", "127.0.0.1:3000"),
			{ID: "off", Hosts: []string{"off.example.com"}, Rules: []Rule{{Handler: Down{}}}},
			{ID: "r", Hosts: []string{"r.example.com"}, Rules: []Rule{{Handler: Redirect{To: "https://x{uri}"}}}},
			{ID: "p", Hosts: []string{"p.example.com"}, Allow: []string{"10.0.0.0/8"}, Certificate: "origin", Rules: []Rule{{Handler: Proxy{URL: "https://example.org"}}}},
			{ID: "c", Hosts: []string{"c.example.com"}, Rules: []Rule{{Handler: Upstream{Address: "127.0.0.1:1", Canary: &Canary{Upstream: "127.0.0.1:2", Percent: 25, Key: "k"}}}}},
			{ID: "m", Hosts: []string{"*.m.example.com"}, Rules: []Rule{
				{PathPrefix: "/api", Handler: Upstream{Address: "127.0.0.1:4"}},
				{Handler: Files{Sources: []FileSource{{Root: "/srv/a"}, {Root: "/srv/b", NotFound: "404.html"}}}},
			}},
		},
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s := roundTrip(caddyServer(everything)).(map[string]any)
		s["listen"] = []any{":443"}
		json.NewEncoder(w).Encode(s)
	}))
	defer srv.Close()
	everything.Platform.Admin = srv.URL
	c := New()
	if got := c.Inspect(context.Background(), everything); got.InSync == nil || !*got.InSync {
		t.Fatalf("what was pushed must compare equal to itself: %+v", got)
	}
	changed := everything
	changed.Vhosts = append([]Vhost(nil), everything.Vhosts...)
	changed.Vhosts[2] = app("off", "off.example.com", "127.0.0.1:3000")
	if got := c.Inspect(context.Background(), changed); got.InSync == nil || *got.InSync {
		t.Errorf("a proxied vhost is not a down one: %+v", got)
	}
}

func TestCaddyInspectCoversTrustedProxiesErrorRoutesAndCertificateBindings(t *testing.T) {
	d := Desired{
		Platform: Platform{TrustedProxies: []string{"10.0.0.0/8"}, Certificates: []Certificate{{Name: "origin", CertFile: "/c/o.pem", KeyFile: "/c/o.key"}}},
		Vhosts:   append([]Vhost{staticVhost()}, Vhost{ID: "p", Hosts: []string{"p.example.com"}, Certificate: "origin", Rules: []Rule{{Handler: Upstream{Address: "127.0.0.1:1"}}}}),
	}
	serving := caddyServer(d)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s := map[string]any{"listen": []any{":443"}}
		for k, v := range serving {
			s[k] = v
		}
		json.NewEncoder(w).Encode(s)
	}))
	defer srv.Close()
	d.Platform.Admin = srv.URL
	c := New()

	if got := c.Inspect(context.Background(), d); got.InSync == nil || !*got.InSync {
		t.Fatalf("what Caddy serves is what is generated: %+v", got)
	}
	if got := c.Inspect(context.Background(), d); !strings.Contains(got.Generated, "www.example.com") {
		t.Errorf("the generated routes list the vhosts: %s", got.Generated)
	}
	for name, mutate := range map[string]func(map[string]any){
		"vhost missing":        func(m map[string]any) { m["routes"] = caddyServer(Desired{Vhosts: d.Vhosts[:1]})["routes"] },
		"trusted proxies gone": func(m map[string]any) { delete(m, "trusted_proxies") },
		"error routes gone":    func(m map[string]any) { delete(m, "errors") },
		"policies gone":        func(m map[string]any) { delete(m, "tls_connection_policies") },
		"automatic https":      func(m map[string]any) { delete(m, "automatic_https") },
	} {
		serving = caddyServer(d)
		mutate(serving)
		if got := c.Inspect(context.Background(), d); got.InSync == nil || *got.InSync {
			t.Errorf("%s must be reported as different: %+v", name, got)
		}
	}
}
