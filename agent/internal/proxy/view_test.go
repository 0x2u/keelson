package proxy

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestDescribeListsEveryRuleInTheOrderTheyAreTried(t *testing.T) {
	d := Desired{Vhosts: []Vhost{
		{ID: "shop/web@prod", Hosts: []string{"shop.example.com", "www.shop.example.com"}, Rules: []Rule{
			{PathPrefix: "/api/*", Handler: Upstream{Address: "127.0.0.1:3001", Canary: &Canary{Upstream: "127.0.0.1:3002", Percent: 20, Key: "k"}}},
			{Handler: Files{Sources: []FileSource{{Root: "/srv/a"}, {Root: "/srv/b"}}}},
		}},
		{ID: "old", Hosts: []string{"old.example.com"}, Rules: []Rule{{Handler: Redirect{To: "https://shop.example.com{uri}"}}}},
		{ID: "ext", Hosts: []string{"ext.example.com"}, Rules: []Rule{{Handler: Proxy{URL: "https://example.org"}}}},
		{ID: "off", Hosts: []string{"off.example.com"}, Rules: []Rule{{Handler: Down{}}}},
	}}
	got := Describe(d)
	want := []RouteView{
		{VhostID: "ext", Hosts: []string{"ext.example.com"}, Kind: KindProxy, Target: "https://example.org"},
		{VhostID: "off", Hosts: []string{"off.example.com"}, Kind: KindDown},
		{VhostID: "old", Hosts: []string{"old.example.com"}, Kind: KindRedirect, Target: "301 https://shop.example.com{uri}"},
		{VhostID: "shop/web@prod", Hosts: []string{"shop.example.com", "www.shop.example.com"}, PathPrefix: "/api", Kind: KindUpstream, Target: "127.0.0.1:3001", Canary: 20},
		{VhostID: "shop/web@prod", Hosts: []string{"shop.example.com", "www.shop.example.com"}, Kind: KindFiles, Target: "/srv/a, /srv/b"},
	}
	if !reflect.DeepEqual(got, want) {
		gb, _ := json.MarshalIndent(got, "", " ")
		wb, _ := json.MarshalIndent(want, "", " ")
		t.Errorf("got %s\nwant %s", gb, wb)
	}
	if got := Describe(Desired{}); got == nil || len(got) != 0 {
		t.Errorf("nothing to describe is an empty list, which serializes as []: %v", got)
	}
}
