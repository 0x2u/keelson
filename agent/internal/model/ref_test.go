package model

import "testing"

func TestParseRef(t *testing.T) {
	cases := []struct {
		in   string
		want Ref
		ok   bool
	}{
		{"shop/web@staging", Ref{"shop", "web", "staging"}, true},
		{"shop/web", Ref{"shop", "web", "production"}, true},
		{"shop/web@pr-12", Ref{"shop", "web", "pr-12"}, true},
		{"shop", Ref{}, false},
		{"shop/web@", Ref{}, false},
		{"Shop/web", Ref{}, false},
		{"shop/we b", Ref{}, false},
		{"/web", Ref{}, false},
	}
	for _, c := range cases {
		got, err := ParseRef(c.in)
		if (err == nil) != c.ok || (c.ok && got != c.want) {
			t.Errorf("ParseRef(%q) = %v, %v", c.in, got, err)
		}
		if c.ok && got.String() != c.in && c.in != "shop/web" {
			t.Errorf("String round trip: %q -> %q", c.in, got.String())
		}
	}
}

func TestRefBase(t *testing.T) {
	if got := Of("shop", "web", "").Base(); got != "shop-web" {
		t.Errorf("production: %s", got)
	}
	if got := Of("shop", "web", "staging").Base(); got != "shop-web-staging" {
		t.Errorf("staging: %s", got)
	}
	l := Of("shop", "web", "staging").Labels(RoleService)
	if l[LabelProject] != "shop" || l[LabelService] != "web" || l[LabelEnv] != "staging" || l[LabelManaged] != "true" {
		t.Errorf("labels: %v", l)
	}
}
