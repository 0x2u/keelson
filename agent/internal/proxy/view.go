package proxy

import (
	"strconv"
	"strings"
)

// Kinds of what a rule answers with.
const (
	KindUpstream = "upstream"
	KindFiles    = "files"
	KindRedirect = "redirect"
	KindProxy    = "proxy"
	KindDown     = "down"
)

// RouteView is what one rule of a vhost answers with. It carries what the proxy knows; the engine adds what only it
// knows (the version that serves, whether it runs) in a view of its own, keyed by VhostID.
type RouteView struct {
	// VhostID is the ID of the vhost.
	VhostID string   `json:"vhost"`
	Hosts   []string `json:"hosts"`
	// PathPrefix is the prefix of the rule; empty for the default rule.
	PathPrefix string `json:"path_prefix,omitempty"`
	// Kind is one of the Kind constants.
	Kind string `json:"kind"`
	// Target is the address of an upstream (of each of its replicas, comma separated) or of a proxy, the roots of files in order (comma separated), or the redirect as
	// "301 https://...". Empty for a service that is down.
	Target string `json:"target,omitempty"`
	// Canary is the share of visitors sent to the new version of an upstream, 0 when there is no canary.
	Canary int `json:"canary,omitempty"`
	// Protected says a password is asked for.
	Protected bool `json:"protected,omitempty"`
	// Closed says why the route lets nobody in, empty when it serves.
	Closed string `json:"closed,omitempty"`
}

// Describe lists the rules of d as the proxy tries them: vhosts in the order their routes are generated, rules in
// their own order.
func Describe(d Desired) []RouteView {
	out := []RouteView{}
	for _, v := range sortedVhosts(d.Vhosts) {
		for _, r := range v.Rules {
			rv := RouteView{VhostID: v.ID, Hosts: v.Hosts, PathPrefix: pathBase(r.PathPrefix)}
			if v.Auth != nil {
				rv.Protected, rv.Closed = true, v.Auth.Closed
			}
			switch h := r.Handler.(type) {
			case Upstream:
				rv.Kind, rv.Target = KindUpstream, strings.Join(h.addresses(), ", ")
				if h.Canary != nil {
					rv.Canary = h.Canary.Percent
				}
			case Files:
				roots := make([]string, len(h.Sources))
				for i, s := range h.Sources {
					roots[i] = s.Root
				}
				rv.Kind, rv.Target = KindFiles, strings.Join(roots, ", ")
			case Redirect:
				rv.Kind, rv.Target = KindRedirect, strconv.Itoa(h.code())+" "+h.To
			case Proxy:
				rv.Kind, rv.Target = KindProxy, h.URL
			case Down:
				rv.Kind = KindDown
			}
			out = append(out, rv)
		}
	}
	return out
}
