package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/confmgr"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
)

func (s *Server) proxyRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/server/proxy"] = s.proxyView
	h["GET /v2/server/proxy/status"] = s.proxyStatus
	h["POST /v2/server/proxy/enable"] = s.enableProxy
	h["GET /v2/projects/{project}/routes"] = s.listRoutes
	h["GET /v2/server/observed"] = s.listObserved
	h["POST /v2/server/observed/{container}/adopt"] = s.adopt
}

func routeKindOf(k string) apitypes.RouteKind {
	switch k {
	case proxy.KindFiles:
		return apitypes.RouteFiles
	case proxy.KindRedirect:
		return apitypes.RouteRedirect
	case proxy.KindProxy:
		return apitypes.RouteUpstream
	}
	return apitypes.RouteService // an upstream of a container, or a service that is down
}

func (s *Server) proxyView(w http.ResponseWriter, r *http.Request) {
	if s.d.Engine == nil {
		unavailable(w, "the reverse proxy")
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	v, err := s.d.Engine.View(c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if v == nil {
		unavailable(w, "the reverse proxy")
		return
	}
	out := apitypes.ProxyView{Type: "caddy", Admin: v.Where, InSync: v.InSync, LiveError: v.LiveError, Generated: v.Generated,
		Routes: make([]apitypes.ProxyRoute, 0, len(v.Routes)), Unrouted: make([]apitypes.Unrouted, 0, len(v.Unrouted))}
	for _, rt := range v.Routes {
		pr := apitypes.ProxyRoute{Kind: routeKindOf(rt.Kind), Hosts: nonNil(rt.Hosts), Target: rt.Target, Version: rt.Version, Running: rt.Running,
			Protected: rt.Protected, Closed: rt.Closed}
		if rt.Service != (model.Ref{}) && pr.Kind != apitypes.RouteRedirect && pr.Kind != apitypes.RouteUpstream {
			ref := rt.Service
			pr.Service = &ref
		}
		if !rt.UpdatedAt.IsZero() {
			t := rt.UpdatedAt.UTC()
			pr.UpdatedAt = &t
		}
		out.Routes = append(out.Routes, pr)
	}
	for _, u := range v.Unrouted {
		out.Unrouted = append(out.Unrouted, apitypes.Unrouted{Ref: u.Service, Reason: u.Reason})
	}
	writeJSON(w, r, http.StatusOK, out)
}

func (s *Server) listRoutes(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("project")
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	if _, err := s.d.Config.Project(name); err != nil {
		s.fail(w, r, err)
		return
	}
	snap, err := s.snapshot(c, name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var routes []apitypes.RouteView
	if p := projectOf(snap.cfg, name); p != nil {
		routes = routesOf(snap, p)
	}
	// A route has no name of its own: its position in the list is its key.
	idx := make([]int, len(routes))
	for i := range idx {
		idx[i] = i
	}
	page, err := pageByKey(idx, func(i int) string { return fmt.Sprintf("%08d", i) }, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := apitypes.Page[apitypes.RouteView]{Items: make([]apitypes.RouteView, 0, len(page.Items)), Next: page.Next}
	for _, i := range page.Items {
		out.Items = append(out.Items, routes[i])
	}
	writeJSON(w, r, http.StatusOK, out)
}

// ---- observed containers

func (s *Server) observedOf(c context.Context, oc deploy.ObservedContainer) apitypes.Observed {
	o := apitypes.Observed{Container: oc.Name, Image: oc.Image, State: oc.State, Status: oc.Status, Ports: portsOf(oc.Ports), Volumes: []string{}, Adoptable: true}
	if oc.Missing {
		o.State, o.Adoptable, o.Reason = "missing", false, "the server file lists it and the engine has no container of that name"
		return o
	}
	if s.d.Docker != nil && oc.ID != "" {
		if d, err := s.d.Docker.Inspect(c, oc.ID); err == nil {
			o.Created = d.Created.UTC()
			o.Restart = d.RestartPolicy
			if len(d.Networks) > 0 {
				o.Network = d.Networks[0]
			}
			o.Volumes = mountsOf(d.Mounts)
		}
	}
	return o
}

// mountsOf writes the mounts of a container as "source:destination[:mode]".
func mountsOf(ms []docker.Mount) []string {
	out := make([]string, 0, len(ms))
	for _, m := range ms {
		src := m.Name
		if m.Type == "bind" {
			src = m.Source
		}
		v := src + ":" + m.Destination
		if m.ReadOnly {
			v += ":ro"
		}
		out = append(out, v)
	}
	return out
}

func (s *Server) listObserved(w http.ResponseWriter, r *http.Request) {
	if s.d.Engine == nil {
		unavailable(w, "the engine")
		return
	}
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	list, err := s.d.Engine.Observed(c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	all := make([]apitypes.Observed, 0, len(list))
	for _, oc := range list {
		all = append(all, s.observedOf(c, oc))
	}
	sort.Slice(all, func(i, j int) bool { return all[i].Container < all[j].Container })
	page, err := pageByKey(all, func(o apitypes.Observed) string { return o.Container }, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, page)
}

// newProjectFile is the document a project starts as when an adoption creates it.
func newProjectFile(name string) []byte {
	return []byte(fmt.Sprintf("schema: %d\nkind: project\nproject: %s\n", model.SchemaVersion, name))
}

// adopt writes the service that describes an observed container into the project's file, as an edit that keeps the
// file's comments, or into a new file, then makes keelson manage the running container as it is (Engine.AdoptInPlace):
// it is not stopped nor recreated, and the service's next deployment replaces it.
func (s *Server) adopt(w http.ResponseWriter, r *http.Request) {
	container := r.PathValue("container")
	var q apitypes.AdoptRequest
	if !decode(w, r, &q, true) {
		return
	}
	ref := q.Ref
	if ref.Env == "" {
		ref.Env = model.EnvProduction
	}
	if !ref.Valid() || ref.Env != model.EnvProduction {
		writeError(w, apitypes.CodeInvalid, "ref must name a service of the production environment: project and service, no other environment")
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	sug, err := s.d.Engine.Adopt(c, container, ref.Project, ref.Service)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var node any
	if err := yaml.Unmarshal([]byte(sug.YAML), &node); err != nil {
		s.fail(w, r, fmt.Errorf("the suggestion is not YAML: %w", err))
		return
	}
	ops := []model.Op{{Op: "set", Path: []any{"services", ref.Service}, Value: node}}
	ch := s.change(r, q.BaseHash, q.Comment, false)
	var out confmgr.Outcome
	cur, err := s.d.Config.Project(ref.Project)
	existing := ""
	if err == nil {
		existing = cur.Content
	}
	// The suggested service declares the variables it needs as secrets; the project has to declare them too, or its own
	// validation refuses the file it has just been given.
	if list, changed := projectSecretsWith(existing, sug.Env); changed {
		ops = append(ops, model.Op{Op: "set", Path: []any{"secrets"}, Value: list})
	}
	switch {
	case errors.Is(err, confmgr.ErrNotFound):
		doc, derr := model.OpenDocument(newProjectFile(ref.Project))
		if derr == nil {
			_, derr = doc.Apply(ops)
		}
		if derr != nil {
			s.fail(w, r, derr)
			return
		}
		out, err = s.d.Config.PutProject(c, ref.Project, doc.Render(), ch)
	case err != nil:
		s.fail(w, r, err)
		return
	default:
		if doc, derr := model.OpenDocument([]byte(cur.Content)); derr == nil {
			if _, exists := doc.Get("services", ref.Service); exists {
				writeError(w, apitypes.CodeConflict, "the project already has a service "+ref.Service)
				return
			}
		}
		out, err = s.d.Config.PatchProject(c, ref.Project, ops, ch)
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if err := s.d.Engine.AdoptInPlace(c, container, ref); err != nil {
		// The file is written and stays: saying the adoption failed as a whole would be a lie, and saying it worked
		// another one. The container keeps running, untouched and still observed.
		code := apitypes.CodeConflict
		if errors.Is(err, deploy.ErrBusy) {
			code = apitypes.CodeBusy
		}
		noteAudit(r, container+" -> "+ref.String()+" (file written, container not taken over)")
		s.record(r.Context(), apitypes.EventConfigChanged, model.Ref{Project: ref.Project}, apitypes.ConfigChange{Project: ref.Project, Hash: out.Hash, Source: apitypes.ConfigAPI})
		writeError(w, code, fmt.Sprintf("the service %s is written in the project's file (hash %s) and stays there, but keelson could not take over the running container %s: %v. The container runs as it did and stays observed: remove the service from the file and adopt it again, or stop the container before the service's first deployment", ref, out.Hash, container, err))
		return
	}
	s.stopObserving(r, container)
	f, err := s.d.Config.Project(ref.Project)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, container+" -> "+ref.String())
	s.record(r.Context(), apitypes.EventConfigChanged, model.Ref{Project: ref.Project}, apitypes.ConfigChange{Project: ref.Project, Hash: out.Hash, Source: apitypes.ConfigAPI})
	writeJSON(w, r, http.StatusOK, apitypes.AdoptResult{Ref: ref, Hash: out.Hash, Content: f.Content, Issues: issuesOf(out.Issues)})
}

// stopObserving takes an adopted container out of the server file's `observed:` list: it is a service now, no longer only
// shown. The project's file is already written when this runs, so a failure here leaves the container listed (nothing is lost,
// and the next look shows it again) and is logged rather than failing an adoption that has happened.
func (s *Server) stopObserving(r *http.Request, container string) {
	cur, err := s.d.Config.Server()
	if err != nil {
		return
	}
	var file struct {
		Observed []struct {
			Container string `yaml:"container"`
		} `yaml:"observed"`
	}
	if err := yaml.Unmarshal([]byte(cur.Content), &file); err != nil {
		return
	}
	for i, o := range file.Observed {
		if o.Container != container {
			continue
		}
		c, cancel := contextWithTimeout(r, probeTimeout)
		defer cancel()
		op := model.Op{Op: model.OpDelete, Path: []any{"observed", i}}
		if _, err := s.d.Config.PatchServer(c, []model.Op{op}, s.change(r, "", "adopted "+container, false)); err != nil {
			s.log.Warn("could not take an adopted container out of observed", "container", container, "err", err)
		}
		return
	}
}

// projectSecretsWith returns the secrets a project file declares at its top level plus the names in add, and whether
// that is more than the file already declares. A declaration that is not a plain name is kept as it is.
func projectSecretsWith(content string, add []string) ([]any, bool) {
	var doc struct {
		Secrets []any `yaml:"secrets"`
	}
	if content != "" {
		_ = yaml.Unmarshal([]byte(content), &doc)
	}
	have := map[string]bool{}
	for _, v := range doc.Secrets {
		if name, ok := v.(string); ok {
			have[name] = true
		}
	}
	list, changed := doc.Secrets, false
	for _, name := range add {
		if !have[name] {
			list, have[name], changed = append(list, name), true, true
		}
	}
	return list, changed
}

// enableTimeout bounds the whole of enabling the proxy: the pull of the image is most of it.
const enableTimeout = 3 * time.Minute

// proxySyncWait is how long enabling waits for the proxy to serve what the agent generates once Caddy answers. A variable so
// that tests need not wait for it.
var proxySyncWait = 30 * time.Second

// configuredAdmin is the admin address the server file names; empty when the file names none (the default one).
func configuredAdmin(cfg *model.Config) string {
	if px := cfg.Server.Platform; px != nil && px.Proxy != nil {
		return px.Proxy.Admin
	}
	return ""
}

func hasProxySection(cfg *model.Config) bool {
	return cfg.Server.Platform != nil && cfg.Server.Platform.Proxy != nil
}

// proxyStatus says whether the server can serve routes, which GET /v2/server/proxy cannot on a server with no proxy.
func (s *Server) proxyStatus(w http.ResponseWriter, r *http.Request) {
	cfg := s.d.Config.Current()
	out := apitypes.ProxyStatus{Configured: hasProxySection(cfg), Admin: cfg.Server.ProxyAdmin()}
	if s.d.ProxySetup != nil {
		c, cancel := reqCtx(r)
		defer cancel()
		st, err := s.d.ProxySetup.State(c, configuredAdmin(cfg))
		if err != nil {
			s.fail(w, r, err)
			return
		}
		out.Admin, out.Answering = st.Admin, st.Answering
		if st.Container != nil {
			out.Managed = true
			out.Container = &apitypes.ProxyContainer{Name: st.Container.Name, Image: st.Container.Image, State: st.Container.State}
		}
	}
	writeJSON(w, r, http.StatusOK, out)
}

// enableProxy makes the machine ready to serve routes: a Caddy answers, the server file tells the agent to drive it, and the
// proxy serves what the agent generates. Each step is skipped when it is already done, so the request can be repeated.
func (s *Server) enableProxy(w http.ResponseWriter, r *http.Request) {
	if s.d.ProxySetup == nil || s.d.Engine == nil {
		unavailable(w, "enabling the proxy")
		return
	}
	c, cancel := contextWithTimeout(r, enableTimeout)
	defer cancel()
	cfg := s.d.Config.Current()
	ens, err := s.d.ProxySetup.Ensure(c, configuredAdmin(cfg))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	wrote := false
	if !hasProxySection(cfg) {
		section := map[string]any{"type": "caddy"}
		if ens.Action != proxy.External {
			// The container the agent started has the log directory mounted; another Caddy is not known to have it.
			section["access_log"] = proxy.AccessLog
		}
		op := model.Op{Op: model.OpSet, Path: []any{"platform", "proxy"}, Value: section}
		out, err := s.d.Config.PatchServer(c, []model.Op{op}, s.change(r, "", "enable the proxy", false))
		if err != nil {
			s.fail(w, r, err)
			return
		}
		wrote = true
		if out.Version != 0 {
			s.record(r.Context(), apitypes.EventConfigChanged, model.Ref{}, apitypes.ConfigChange{Hash: out.Hash, Source: apitypes.ConfigAPI})
		}
	}
	if err := s.waitInSync(c); err != nil {
		s.fail(w, r, err)
		return
	}
	res := apitypes.ProxyEnableResult{Managed: ens.Action != proxy.External, Container: ens.Container, Image: ens.Image, ConfigWritten: wrote, InSync: true}
	admin := cfg.Server.ProxyAdmin()
	switch {
	case ens.Action == proxy.Created:
		res.Outcome, res.Message = apitypes.ProxyEnabled, "Caddy runs in the container "+proxy.Container+" and the proxy is ready: a service with a domain is served as soon as its DNS record points at this server."
	case ens.Action == proxy.Started:
		res.Outcome, res.Message = apitypes.ProxyRepaired, "The container "+proxy.Container+" was not running; it runs again."
	case ens.Action == proxy.External && wrote:
		res.Outcome, res.Message = apitypes.ProxyConfigured, "A Caddy that Keelson does not manage already answers on "+admin+": no container was started, and the agent now drives that Caddy (it replaces the configuration it has with its own routes)."
	case ens.Action == proxy.External:
		res.Outcome, res.Message = apitypes.ProxyAlready, "The proxy was already enabled, on a Caddy that Keelson does not manage: nothing changed."
	case wrote:
		res.Outcome, res.Message = apitypes.ProxyEnabled, "The container "+proxy.Container+" already ran: the server file now tells the agent to drive it."
	default:
		res.Outcome, res.Message = apitypes.ProxyAlready, "The proxy was already enabled: nothing changed."
	}
	noteAudit(r, string(res.Outcome))
	writeJSON(w, r, http.StatusOK, res)
}

// waitInSync waits until the proxy serves what the agent generates. The agent loads its routes into a Caddy that is new to
// it within moments of the server file changing (the engine reconciles), so a short wait is the normal case.
func (s *Server) waitInSync(ctx context.Context) error {
	deadline := time.Now().Add(proxySyncWait)
	var why string
	for {
		v, err := s.d.Engine.View(ctx)
		if err == nil && v != nil {
			if v.InSync != nil && *v.InSync {
				return nil
			}
			why = v.LiveError
		}
		if !time.Now().Before(deadline) {
			msg := "Caddy answers, but the proxy does not serve what the agent generates yet. The agent keeps trying every few seconds: open the Proxy tab in a moment, and look at the agent's log (journalctl -u keelson-agent) if it stays out of sync."
			if why != "" {
				msg = "Caddy answers, but the agent could not load its routes into it (" + why + "). The agent keeps trying every few seconds: look at its log (journalctl -u keelson-agent) if this stays."
			}
			return &proxy.SetupError{Code: apitypes.CodeUnavailable, Reason: apitypes.ReasonProxyNotInSync, Msg: msg}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(300 * time.Millisecond):
		}
	}
}
