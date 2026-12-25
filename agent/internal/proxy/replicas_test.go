package proxy

import (
	"encoding/json"
	"io"
	"maps"
	"net/http/cookiejar"
	"slices"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
)

func replicated(up Upstream) Desired {
	return Desired{Vhosts: []Vhost{{ID: "web", Hosts: []string{"a.example.com"}, Rules: []Rule{{Handler: up}}}}}
}

func TestOneReplicaIsProxiedAsBefore(t *testing.T) {
	one, err := BuildConfig(replicated(Upstream{Address: "127.0.0.1:1", Balance: model.BalanceSticky}))
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(one)
	for _, word := range []string{"selection_policy", "health_checks", "cookie"} {
		if strings.Contains(string(raw), word) {
			t.Errorf("one container has nothing to balance, but the route carries %q: %s", word, raw)
		}
	}
}

func TestACanaryOfReplicasKeepsItsShareAndUsesEveryReplica(t *testing.T) {
	for _, c := range []struct{ stable, canary, percent int }{{3, 3, 10}, {2, 3, 50}, {3, 1, 33}, {1, 4, 1}, {5, 5, 25}} {
		names := func(prefix string, n int) (out []string) {
			for i := range n {
				out = append(out, prefix+string(rune('a'+i)))
			}
			return out
		}
		ups, weights := canaryPool(names("old-", c.stable), names("new-", c.canary), c.percent)
		draws, total, fresh := map[string]int{}, 0, 0
		for i, w := range weights {
			dial := ups[i].(map[string]any)["dial"].(string)
			draws[dial] += w.(int)
			total += w.(int)
			if strings.HasPrefix(dial, "new-") {
				fresh += w.(int)
			}
		}
		if fresh*100 != c.percent*total {
			t.Errorf("%+v: %d draws of %d go to the new version", c, fresh, total)
		}
		if len(draws) != c.stable+c.canary {
			t.Errorf("%+v: only %v are ever drawn", c, slices.Collect(maps.Keys(draws)))
		}
		for _, prefix := range []string{"old-", "new-"} {
			low, high := total, 0
			for dial, n := range draws {
				if strings.HasPrefix(dial, prefix) {
					low, high = min(low, n), max(high, n)
				}
			}
			if high-low > 1 {
				t.Errorf("%+v: the replicas %s* are drawn from %d to %d times", c, prefix, low, high)
			}
		}
	}
}

func TestRealCaddySharesTheVisitorsBetweenReplicas(t *testing.T) {
	c := StartRealCaddy(t)
	a, b, d := versionServer(t, c, "a"), versionServer(t, c, "b"), versionServer(t, c, "d")
	// Nothing listens on the port of a replica that crashed: the gateway refuses the connection.
	dead := strings.TrimSuffix(a, a[strings.LastIndex(a, ":")+1:]) + "1"

	get := func(t *testing.T, n int, jar *cookiejar.Jar) map[string]int {
		t.Helper()
		cl := c.Client()
		if jar != nil {
			cl.Jar = jar
		}
		seen := map[string]int{}
		for range n {
			resp, err := cl.Get("https://a.example.com/")
			if err != nil {
				t.Fatal(err)
			}
			body, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			if resp.StatusCode != 200 {
				t.Fatalf("a request was answered %d", resp.StatusCode)
			}
			seen[string(body)]++
		}
		return seen
	}
	apply := func(up Upstream) {
		d := replicated(up)
		d.Platform = c.Platform()
		c.Apply(d)
		c.Get("a.example.com", "/", nil) // waits for the certificate
	}

	apply(Upstream{Address: a, More: []string{b, d}, Balance: model.BalanceRoundRobin})
	if seen := get(t, 30, nil); seen["a"] != 10 || seen["b"] != 10 || seen["d"] != 10 {
		t.Errorf("round robin over three replicas: %v", seen)
	}

	apply(Upstream{Address: a, More: []string{b, d}, Balance: model.BalanceLeastConn})
	if seen := get(t, 60, nil); len(seen) != 3 {
		t.Errorf("least connections over three idle replicas uses %v", seen)
	}

	for _, balance := range []string{model.BalanceLeastConn, model.BalanceRoundRobin, model.BalanceSticky} {
		apply(Upstream{Address: a, More: []string{dead, b}, Balance: balance})
		if seen := get(t, 30, nil); seen["a"]+seen["b"] != 30 || seen["a"] == 0 || seen["b"] == 0 {
			t.Errorf("%s with one replica down: %v", balance, seen)
		}
	}

	apply(Upstream{Address: a, More: []string{b, d}, Balance: model.BalanceSticky})
	places := map[string]bool{}
	for range 12 {
		jar, _ := cookiejar.New(nil)
		seen := get(t, 5, jar)
		if len(seen) != 1 {
			t.Errorf("a browser was sent to several replicas: %v", seen)
		}
		for name := range seen {
			places[name] = true
		}
	}
	if len(places) < 2 {
		t.Errorf("twelve browsers all went to %v", places)
	}
}
