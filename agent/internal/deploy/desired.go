package deploy

import (
	"context"
	"path/filepath"
	"sort"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/steps"
	"github.com/0x2u/keelson/agent/internal/store"
)

// SiteRoot is the directory the proxy serves the current version of a static or files service from: the link `current`
// in the version directory of the service. The activators of those kinds write it; the proxy description only reads it.
func SiteRoot(dataDir string, ref model.Ref) string {
	return filepath.Join(dataDir, "sites", ref.Base(), "current")
}

// envGroup is the services of one environment that run here: what the routes of the environment send visitors to.
type envGroup struct {
	project   *model.Project
	env       *model.Env
	instances map[string]Instance
}

// groups lists the environments that have something to serve on this server: those the files declare and those
// generated for a pull request, which live in the store. An environment generated from a template that is gone is left
// out: nothing routes to it and the sweeper removes it.
func (e *Engine) groups(ctx context.Context) ([]envGroup, error) {
	cfg := e.config()
	var out []envGroup
	index := map[*model.Env]int{}
	for _, in := range cfg.Instances() {
		i, ok := index[in.Env]
		if !ok {
			i = len(out)
			index[in.Env] = i
			out = append(out, envGroup{project: in.Project, env: in.Env, instances: map[string]Instance{}})
		}
		out[i].instances[in.Ref.Service] = Instance{Instance: in, Server: cfg.Server}
	}
	// An environment that only routes (to an upstream nobody here deploys, or to a redirect) has no instance, and is served all the same.
	for _, ro := range cfg.RouteOnly() {
		out = append(out, envGroup{project: ro.Project, env: ro.Env, instances: map[string]Instance{}})
	}
	rows, err := e.st.Environments(ctx, "")
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		p := projectOf(cfg, row.Project)
		pr, ok := model.ParsePreviewEnv(row.Name)
		if p == nil || !ok {
			continue
		}
		env, err := p.Instantiate(row.Template, pr)
		if err != nil {
			continue
		}
		g := envGroup{project: p, env: env, instances: map[string]Instance{}}
		for _, in := range cfg.EnvInstances(p, env) {
			g.instances[in.Ref.Service] = Instance{Instance: in, Server: cfg.Server}
		}
		out = append(out, g)
	}
	return out, nil
}

func projectOf(cfg *model.Config, name string) *model.Project {
	for _, p := range cfg.Projects {
		if p.Name == name {
			return p
		}
	}
	return nil
}

// desiredInput is everything the description of the proxy is made from.
type desiredInput struct {
	server   *model.Server
	groups   []envGroup
	states   map[model.Ref]store.ServiceState
	canaries map[model.Ref]proxy.Canary
	previous map[model.Ref]string
	dataDir  string
	// auth is the password protection of the routes that ask for one, by vhost (see Engine.routeAuth).
	auth map[string]*proxy.Auth
}

// ruleRefs says, for each rule of a vhost in order, the service it sends visitors to (the zero Ref for a redirect or a
// fixed address).
type ruleRefs map[string][]model.Ref

// buildDesired describes what the proxy serves: the routes of every environment, with each service answered from its
// state. A service that has nothing to serve yet (never deployed) has no rule; one the file stops answers 503. A vhost
// with no rule is left out.
func buildDesired(in desiredInput) (proxy.Desired, ruleRefs) {
	d := proxy.Desired{Platform: platformOf(in.server)}
	refs := ruleRefs{}
	for _, g := range in.groups {
		for i, route := range g.env.Routes {
			v := proxy.Vhost{ID: vhostID(g.project.Name, g.env.Name, i), Hosts: route.AllHosts(), Headers: route.Headers, Tuning: tuningOf(route.Proxy)}
			if route.TLS != nil {
				v.Certificate = route.TLS.Certificate
			}
			if route.Access != nil {
				v.Allow = route.Access.Allow
				if route.Access.BasicAuth != nil {
					if v.Auth = in.auth[v.ID]; v.Auth == nil {
						v.Auth = &proxy.Auth{Closed: "its passwords were not read"}
					}
				}
			}
			var rules []proxy.Rule
			var targets []model.Ref
			add := func(prefix string, h proxy.Handler, ref model.Ref) {
				rules = append(rules, proxy.Rule{PathPrefix: prefix, Handler: h})
				targets = append(targets, ref)
			}
			switch {
			case route.Redirect != nil:
				code := route.Redirect.Code
				if code == 0 {
					code = model.DefaultRedirectCode
				}
				add("", proxy.Redirect{To: route.Redirect.To, Code: code}, model.Ref{})
			case route.Upstream != "":
				add("", proxy.Proxy{URL: route.Upstream}, model.Ref{})
			default:
				for _, p := range route.Paths {
					if h, ref, ok := in.handler(g, p.To); ok {
						add(p.Path, h, ref)
					}
				}
				if h, ref, ok := in.handler(g, route.To); ok {
					add("", h, ref)
				}
			}
			if len(rules) == 0 {
				continue
			}
			v.Rules = rules
			d.Vhosts = append(d.Vhosts, v)
			refs[v.ID] = targets
		}
	}
	sort.SliceStable(d.Vhosts, func(i, j int) bool { return d.Vhosts[i].ID < d.Vhosts[j].ID })
	return d, refs
}

// handler answers for the services a rule targets: an upstream for a container, the roots of the versions for static and
// files services in order, 503 for a service the file stops. ok is false when nothing can answer yet.
func (in desiredInput) handler(g envGroup, to []string) (proxy.Handler, model.Ref, bool) {
	var sources []proxy.FileSource
	var first model.Ref
	for _, name := range to {
		inst, ok := g.instances[name]
		if !ok {
			continue // on another server: a file that routes there was refused at load
		}
		if first == (model.Ref{}) {
			first = inst.Ref
		}
		if !inst.Enabled() {
			return proxy.Down{}, inst.Ref, true
		}
		switch sp := inst.Service.Spec.(type) {
		case *model.Container:
			st, deployed := in.states[inst.Ref]
			switch {
			case deployed && st.HostPort != 0:
				up := proxy.Upstream{Address: loopback(st.HostPort)}
				for _, r := range st.Others {
					up.More = append(up.More, loopback(r.HostPort))
				}
				if len(up.More) > 0 {
					up.Balance = sp.Run.BalancePolicy()
				}
				if c, ok := in.canaries[inst.Ref]; ok {
					up.Canary = &c
				}
				up.Previous = in.previous[inst.Ref]
				return up, inst.Ref, true
			case len(hostPortsOf(sp.Run)) > 0:
				// Not deployed yet: the container the service ran as before it was managed (docker compose, on that very
				// port) keeps serving through the proxy until the first deployment takes it over, with no gap at the moment
				// the service is declared. While nothing listens there the answer is 502.
				return proxy.Upstream{Address: loopback(sp.Run.Port.Host[0])}, inst.Ref, true
			}
			return nil, inst.Ref, false
		case *model.Static:
			if _, ok := in.states[inst.Ref]; ok {
				src := proxy.FileSource{Root: SiteRoot(in.dataDir, inst.Ref), Older: steps.OlderLinks(sitesDir(in.dataDir, inst.Ref))}
				if s := sp.Serve; s != nil {
					src.Index, src.NotFound, src.TryFiles, src.Immutable = s.Index, s.NotFound, s.TryFiles, s.Immutable
				}
				sources = append(sources, src)
			}
		case *model.Files:
			if _, ok := in.states[inst.Ref]; ok {
				sources = append(sources, proxy.FileSource{Root: SiteRoot(in.dataDir, inst.Ref)})
			}
		}
	}
	if len(sources) == 0 {
		return nil, first, false
	}
	return proxy.Files{Sources: sources}, first, true
}

// platformOf is the proxy part of a server file, as the proxy driver wants it.
func platformOf(srv *model.Server) proxy.Platform {
	p := proxy.Platform{Admin: srv.ProxyAdmin()}
	if srv == nil || srv.Platform == nil || srv.Platform.Proxy == nil {
		return p
	}
	px := srv.Platform.Proxy
	p.ACMEEmail, p.TLS, p.AccessLog, p.TrustedProxies, p.ClientIPHeader = px.ACMEEmail, px.TLS, px.AccessLog, px.TrustedProxies, px.ClientIPHeader
	for _, c := range px.Certificates {
		p.Certificates = append(p.Certificates, proxy.Certificate{Name: c.Name, CertFile: c.CertFile, KeyFile: c.KeyFile})
	}
	return p
}
