package proxy

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestACanaryKeepsABrowserOnItsVersionWithACookieKeyedByTheStep(t *testing.T) {
	cfg, err := BuildConfig(Desired{Vhosts: []Vhost{{
		ID: "web", Hosts: []string{"a.example.com"},
		Rules: []Rule{{Handler: Upstream{Address: "127.0.0.1:1", Canary: &Canary{Upstream: "127.0.0.1:2", Percent: 50, Key: "dep-50"}}}},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(cfg)
	for _, want := range []string{`"policy":"cookie"`, `"name":"keelson_canary"`, `"secret":"dep-50"`, `"policy":"weighted_round_robin"`} {
		if !strings.Contains(string(b), want) {
			t.Errorf("the route must carry %s: %s", want, b)
		}
	}
}

func TestTheWeightsOfACanaryAddUpToTheShareAndAreSpreadOverTheCycle(t *testing.T) {
	for _, percent := range []int{1, 10, 20, 25, 33, 50, 60, 90, 99} {
		ups, weights := canaryPool("stable", "new", percent)
		if len(ups) != len(weights) {
			t.Fatalf("%d%%: %d upstreams, %d weights", percent, len(ups), len(weights))
		}
		// Walk the cycle as Caddy does: draw number n takes the upstream whose weights span n.
		var cycle []string
		for i, w := range weights {
			for range w.(int) {
				cycle = append(cycle, ups[i].(map[string]any)["dial"].(string))
			}
		}
		if len(cycle) != 100 {
			t.Fatalf("%d%%: the cycle has %d draws, want 100", percent, len(cycle))
		}
		n := 0
		for _, d := range cycle {
			if d == "new" {
				n++
			}
		}
		if n != percent {
			t.Errorf("%d%%: %d draws of 100 go to the new version", percent, n)
		}
		// What matters on a quiet site: the new version must not wait for the end of the cycle. The longest run of the
		// stable version is what the first visitors of a step can all draw.
		run, longest := 0, 0
		for _, d := range cycle {
			if d == "stable" {
				run++
				longest = max(longest, run)
			} else {
				run = 0
			}
		}
		if bound := (100 + percent - 1) / percent; percent <= 50 && longest > bound {
			t.Errorf("%d%%: %d stable draws in a row, at most %d expected: a quiet site would see no new version", percent, longest, bound)
		}
	}
}

func TestAnUpstreamWithoutACanaryIsExactlyWhatItWas(t *testing.T) {
	cfg, err := BuildConfig(Desired{Vhosts: []Vhost{{ID: "web", Hosts: []string{"a.example.com"}, Rules: []Rule{{Handler: Upstream{Address: "127.0.0.1:1"}}}}}})
	if err != nil {
		t.Fatal(err)
	}
	got, _ := json.Marshal(cfg)
	for _, word := range []string{"load_balancing", "selection_policy", "cookie"} {
		if strings.Contains(string(got), word) {
			t.Errorf("an upstream with no canary must not mention %q: %s", word, got)
		}
	}
}

func TestACanaryNeedsAnUpstreamAndAShareBetween1And99(t *testing.T) {
	for _, c := range []Canary{{Upstream: "", Percent: 10}, {Upstream: "x:1", Percent: 0}, {Upstream: "x:1", Percent: 100}} {
		_, err := BuildConfig(Desired{Vhosts: []Vhost{{ID: "web", Hosts: []string{"a.example.com"}, Rules: []Rule{{Handler: Upstream{Address: "y:1", Canary: &c}}}}}})
		if err == nil {
			t.Errorf("canary %+v must be refused", c)
		}
	}
}

// versionServer answers every request with its name, so that a test knows which version it reached. The container can
// reach it: it listens on every address and is returned by the gateway's.
func versionServer(t *testing.T, c *RealCaddy, name string) string {
	t.Helper()
	ln, err := net.Listen("tcp", "0.0.0.0:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, name) }))
	srv.Listener = ln
	srv.Start()
	t.Cleanup(srv.Close)
	return net.JoinHostPort(c.Gateway, fmt.Sprint(ln.Addr().(*net.TCPAddr).Port))
}

// visitors makes n browsers (each with its own cookies) request host four times and says how many only ever reached
// the new version, only the old one, and both.
func visitors(t *testing.T, c *RealCaddy, jars []*cookiejar.Jar, host string) (onlyNew, onlyOld, both int) {
	t.Helper()
	for _, jar := range jars {
		cl := c.Client()
		cl.Jar = jar
		seen := map[string]bool{}
		for range 4 {
			resp, err := cl.Get("https://" + host + "/")
			if err != nil {
				t.Fatal(err)
			}
			b, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			seen[string(b)] = true
		}
		switch {
		case len(seen) > 1:
			both++
		case seen["new"]:
			onlyNew++
		default:
			onlyOld++
		}
	}
	return
}

func TestRealCaddyCanaryGivesTheNewVersionItsShareAndNeverMixesAVisitor(t *testing.T) {
	c := StartRealCaddy(t)
	oldUp, newUp := versionServer(t, c, "old"), versionServer(t, c, "new")
	const host = "canary.test"
	apply := func(u Upstream) {
		t.Helper()
		c.Apply(Desired{Platform: c.Platform(), Vhosts: []Vhost{{ID: "web", Hosts: []string{host}, Rules: []Rule{{Handler: u}}}}})
	}
	apply(Upstream{Address: oldUp})
	c.Get(host, "/", nil) // the first request of a host waits for its certificate

	jars := make([]*cookiejar.Jar, 100)
	for i := range jars {
		jars[i], _ = cookiejar.New(nil)
	}

	apply(Upstream{Address: oldUp, Canary: &Canary{Upstream: newUp, Percent: 10, Key: "dep-10"}})
	// A quiet site: the first twenty visitors of a step must already include the new version (it would not at all with
	// the weights in the order of the list, which give the first 90 visitors to the old one).
	if n, _, _ := visitors(t, c, jars[:20], host); n < 1 || n > 3 {
		t.Errorf("20 visitors at 10%% is 2, %d reached the new version", n)
	}
	onlyNew, onlyOld, both := visitors(t, c, jars, host)
	t.Logf("10%%: %d on the new version, %d on the old, %d on both", onlyNew, onlyOld, both)
	if both != 0 {
		t.Errorf("%d visitors saw both versions: a page and its assets must come from one", both)
	}
	if onlyNew < 9 || onlyNew > 11 {
		t.Errorf("10%% of 100 visitors is 10, %d got the new version", onlyNew)
	}

	// The next step is a new draw: a cookie given at 10% must not decide who is in the 50%.
	apply(Upstream{Address: oldUp, Canary: &Canary{Upstream: newUp, Percent: 50, Key: "dep-50"}})
	onlyNew, onlyOld, both = visitors(t, c, jars, host)
	t.Logf("50%%: %d on the new version, %d on the old, %d on both", onlyNew, onlyOld, both)
	if both != 0 {
		t.Errorf("%d visitors saw both versions inside one step", both)
	}
	if onlyNew < 45 || onlyNew > 55 {
		t.Errorf("50%% of 100 visitors is about 50, %d got the new version", onlyNew)
	}

	// The end of the rollout: everyone goes to the new version, whatever their cookie says.
	apply(Upstream{Address: newUp})
	if onlyNew, _, both = visitors(t, c, jars, host); onlyNew != 100 || both != 0 {
		t.Errorf("after the last step all 100 visitors must be on the new version: %d, both %d", onlyNew, both)
	}

	// The way back: everyone returns to the version that served, including those who carry a cookie for the new one.
	apply(Upstream{Address: oldUp, Canary: &Canary{Upstream: newUp, Percent: 50, Key: "dep-50"}})
	visitors(t, c, jars, host)
	apply(Upstream{Address: oldUp})
	if _, onlyOld, both = visitors(t, c, jars, host); onlyOld != 100 || both != 0 {
		t.Errorf("after a rollback all 100 visitors must be on the old version: %d, both %d", onlyOld, both)
	}
}
