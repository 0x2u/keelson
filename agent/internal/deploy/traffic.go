package deploy

import (
	"context"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ServedHosts maps every host the proxy is told to answer for to the service its route sends visitors to: the service of
// the route's default rule (what no path prefix catches), else of its first rule that reaches one; the zero Ref for a
// redirect or an address. It is how the access log's requests are put on services. A wildcard stays "*.example.com".
func (e *Engine) ServedHosts(ctx context.Context) (map[string]model.Ref, error) {
	e.px.mu.Lock()
	d, refs, err := e.desired(ctx, desiredOpts{})
	e.px.mu.Unlock()
	if err != nil {
		return nil, err
	}
	out := map[string]model.Ref{}
	for _, v := range d.Vhosts {
		var ref model.Ref
		targets := refs[v.ID]
		for i, r := range v.Rules {
			if i >= len(targets) || targets[i] == (model.Ref{}) {
				continue
			}
			if ref == (model.Ref{}) || r.PathPrefix == "" || r.PathPrefix == "/" {
				ref = targets[i]
			}
		}
		for _, h := range v.Hosts {
			out[h] = ref
		}
	}
	return out, nil
}
