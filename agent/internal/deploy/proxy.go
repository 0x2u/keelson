package deploy

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/store"
)

// driftSilence is how long after a proxy.drifted event the next one is held back: the reconciler runs every few
// seconds, and a drift that lasts must not send a message at every run.
const driftSilence = time.Hour

// driverBox holds a driver in an atomic pointer: an interface value cannot be stored in one directly.
type driverBox struct{ proxy.Driver }

// proxyState is what the engine remembers about the proxy. mu serializes the changes to the proxy and to the state of
// the services, which must move together: a route must never point at a container that the state does not know about.
type proxyState struct {
	mu sync.Mutex
	// driver is the proxy the engine drives, nil when the server has none: the server file can gain or lose its
	// platform.proxy section while the agent runs (see SetProxy).
	driver     atomic.Pointer[driverBox]
	applied    proxy.Desired
	appliedSet bool
	// canaries are the canary deployments under way, by service: the new version that receives a share of the visitors
	// next to the one in the state. They are memory only, on purpose: an agent that restarts mid-rollout comes back with
	// the state, which names the version that served, and the reconciler puts every visitor back on it.
	canaries map[model.Ref]proxy.Canary
	// previous are the addresses of the versions just replaced and still running, by service: the proxy asks them for the
	// files of their pages (see proxy.Upstream). Memory only, as the canaries are.
	previous map[model.Ref]string
	// misses are how many looks in a row each replica of a service that has several failed, and aside the replicas that are
	// being restarted: neither gets visitors (see inRotation).
	misses map[string]int
	aside  map[string]bool
	// leaving are the environments being removed: their routes are out of the proxy for good, even though their rows are
	// still in the store, so that the reconciler does not bring a route back while the containers are being stopped.
	leaving map[envKey]bool
	// driftSince is when the proxy was last found drifted and said so: a drift that lasts is reported once per
	// driftSilence (see reportDrift).
	driftSince time.Time
	// closed are the routes last found closed for want of a password, with why; hashFailure the last failure to keep
	// their hashes. Both are there to say a lasting cause once.
	closed      map[string]string
	hashFailure string
	// pv is the state of the generated environments (see preview.go). It lives here because the engine has one field
	// for everything that decides what the proxy serves.
	pv previewState
}

// desiredOpts varies the description of the proxy: a state that replaces the stored one of its service, and the states
// the reconciler checked against the engine.
type desiredOpts struct {
	override *store.ServiceState
	// states, when set, are used instead of the stored ones (the reconciler's, checked against the engine).
	states []store.ServiceState
}

type envKey struct{ project, env string }

// desired builds the description of the proxy. The caller holds px.mu when it goes on to apply it.
func (e *Engine) desired(ctx context.Context, o desiredOpts) (proxy.Desired, ruleRefs, error) {
	states := o.states
	if states == nil {
		var err error
		if states, err = e.st.ServiceStates(ctx, ""); err != nil {
			return proxy.Desired{}, nil, err
		}
	}
	byRef := make(map[model.Ref]store.ServiceState, len(states)+1)
	for _, s := range states {
		byRef[s.Ref] = e.inRotation(s)
	}
	if o.override != nil {
		byRef[o.override.Ref] = e.inRotation(*o.override)
	}
	groups, err := e.groups(ctx)
	if err != nil {
		return proxy.Desired{}, nil, err
	}
	if len(e.px.leaving) > 0 {
		groups = filterGroups(groups, func(g envGroup) bool { return e.px.leaving[envKey{g.project.Name, g.env.Name}] })
	}
	d, refs := buildDesired(desiredInput{
		server: e.config().Server, groups: groups, states: byRef, canaries: e.px.canaries, previous: e.px.previous, dataDir: e.o.DataDir,
		auth: e.routeAuth(groups),
	})
	return d, refs, nil
}

// filterGroups drops the groups for which drop is true.
func filterGroups(groups []envGroup, drop func(envGroup) bool) []envGroup {
	out := groups[:0:0]
	for _, g := range groups {
		if !drop(g) {
			out = append(out, g)
		}
	}
	return out
}

// apply pushes d to the proxy unless it already serves exactly that. The caller holds px.mu.
func (e *Engine) apply(ctx context.Context, d proxy.Desired) error {
	drv := e.proxyDriver()
	if drv == nil {
		return nil
	}
	if e.px.appliedSet && reflect.DeepEqual(d, e.px.applied) {
		return nil
	}
	if err := drv.Apply(ctx, d); err != nil {
		return err
	}
	e.px.applied, e.px.appliedSet = d, true
	return nil
}

// proxyDriver is the driver of the proxy the engine drives now; nil when the server has none.
func (e *Engine) proxyDriver() proxy.Driver {
	if p := e.px.driver.Load(); p != nil {
		return p.Driver
	}
	return nil
}

// SetProxy gives the engine the proxy to drive, or none when d is nil: the server file gained or lost its platform.proxy
// section. What the engine remembers having applied says nothing about another proxy, so the next reconcile loads the
// routes again.
func (e *Engine) SetProxy(d proxy.Driver) {
	e.px.mu.Lock()
	defer e.px.mu.Unlock()
	if d == nil {
		e.px.driver.Store(nil)
	} else {
		e.px.driver.Store(&driverBox{Driver: d})
	}
	e.px.applied, e.px.appliedSet = proxy.Desired{}, false
}

// switchTraffic points the proxy at the container st names and records it in the state of the service, as one step under
// px.mu. If recording fails the previous routes are restored, so that the proxy never serves a container the state does
// not know.
func (e *Engine) switchTraffic(ctx context.Context, st store.ServiceState) error {
	return e.switchTrafficFrom(ctx, st, 0)
}

// switchTrafficFrom is switchTraffic from a version that still runs on the host port previous (0: none): until
// dropPrevious the proxy asks it for the files of the pages it has already sent.
func (e *Engine) switchTrafficFrom(ctx context.Context, st store.ServiceState, previous int) error {
	e.px.mu.Lock()
	defer e.px.mu.Unlock()
	delete(e.px.previous, st.Ref)
	if previous != 0 && previous != st.HostPort {
		if e.px.previous == nil {
			e.px.previous = map[model.Ref]string{}
		}
		e.px.previous[st.Ref] = loopback(previous)
	}

	// From here st alone serves the service: a canary ends with the switch, in the same step, so that the visitors never
	// go back to the previous version in between.
	prev, hadCanary := e.px.canaries[st.Ref]
	delete(e.px.canaries, st.Ref)
	restore := func() {
		delete(e.px.previous, st.Ref)
		if hadCanary {
			e.px.canaries[st.Ref] = prev
		}
	}
	d, _, err := e.desired(ctx, desiredOpts{override: &st})
	if err != nil {
		restore()
		return err
	}
	if err := e.apply(ctx, d); err != nil {
		restore()
		return err
	}
	if err := e.st.SetServiceState(ctx, st, e.now()); err != nil {
		delete(e.px.previous, st.Ref)
		if back, _, derr := e.desired(ctx, desiredOpts{}); derr == nil {
			_ = e.apply(ctx, back)
		}
		return fmt.Errorf("record the state of the service: %w", err)
	}
	return nil
}

// dropPrevious takes the version a service had before out of the proxy, before it is stopped. A proxy that cannot be
// reached is put right by the reconciler, which no longer knows it.
func (e *Engine) dropPrevious(ctx context.Context, ref model.Ref) {
	e.px.mu.Lock()
	defer e.px.mu.Unlock()
	if _, ok := e.px.previous[ref]; !ok {
		return
	}
	delete(e.px.previous, ref)
	d, _, err := e.desired(ctx, desiredOpts{})
	if err == nil {
		err = e.apply(ctx, d)
	}
	if err != nil {
		e.log.Warn("could not take the previous version out of the proxy", "service", ref.String(), "err", err)
	}
}

// setCanary gives the new version of a service its share of the visitors, as one step under px.mu. When the proxy
// refuses it nothing changes.
func (e *Engine) setCanary(ctx context.Context, ref model.Ref, c proxy.Canary) error {
	e.px.mu.Lock()
	defer e.px.mu.Unlock()
	prev, had := e.px.canaries[ref]
	if e.px.canaries == nil {
		e.px.canaries = map[model.Ref]proxy.Canary{}
	}
	e.px.canaries[ref] = c
	d, _, err := e.desired(ctx, desiredOpts{})
	if err == nil {
		err = e.apply(ctx, d)
	}
	if err != nil {
		if had {
			e.px.canaries[ref] = prev
		} else {
			delete(e.px.canaries, ref)
		}
		return err
	}
	return nil
}

// endCanary puts every visitor of the service back on the version in the state.
func (e *Engine) endCanary(ctx context.Context, ref model.Ref) error {
	e.px.mu.Lock()
	defer e.px.mu.Unlock()
	prev, had := e.px.canaries[ref]
	if !had {
		return nil
	}
	delete(e.px.canaries, ref)
	d, _, err := e.desired(ctx, desiredOpts{})
	if err == nil {
		err = e.apply(ctx, d)
	}
	if err != nil {
		e.px.canaries[ref] = prev // the proxy still shares the traffic: the reconciler must not be told otherwise
		return err
	}
	return nil
}

// dropCanary is endCanary for a deployment that failed for another reason: best effort, on a context that survives the
// deployment's own. A proxy that cannot be reached is put right by the reconciler, which no longer knows the canary.
func (e *Engine) dropCanary(ctx context.Context, ref model.Ref) {
	cctx, cancel := cleanupContext(ctx)
	defer cancel()
	if err := e.endCanary(cctx, ref); err != nil {
		e.log.Warn("could not take a canary out of the proxy", "service", ref.String(), "err", err)
	}
}

// leaveRoutes takes the routes of an environment out of the proxy and keeps them out until done is called: the
// environment is about to be removed, and its containers must receive no more visitors while they are stopped. When the
// proxy refuses, nothing changes.
func (e *Engine) leaveRoutes(ctx context.Context, project, env string) (done func(), err error) {
	e.px.mu.Lock()
	defer e.px.mu.Unlock()
	k := envKey{project, env}
	if e.px.leaving == nil {
		e.px.leaving = map[envKey]bool{}
	}
	e.px.leaving[k] = true
	d, _, err := e.desired(ctx, desiredOpts{})
	if err == nil {
		err = e.apply(ctx, d)
	}
	if err != nil {
		delete(e.px.leaving, k)
		return nil, err
	}
	return func() {
		e.px.mu.Lock()
		delete(e.px.leaving, k)
		e.px.mu.Unlock()
	}, nil
}

// liveStates are the states of the services checked against the engine: Docker may hand a restarted container another
// random host port (which is corrected, in the store too), and a container can be gone or stopped (its service has no
// route then). The route of one being replaced stays: the proxy holds the requests for the seconds nothing listens,
// where a host without a route would answer them with nothing. Services that are not containers keep their state as it is.
func (e *Engine) liveStates(ctx context.Context) ([]store.ServiceState, error) {
	states, err := e.st.ServiceStates(ctx, "")
	if err != nil {
		return nil, err
	}
	groups, err := e.groups(ctx)
	if err != nil {
		return nil, err
	}
	instances := map[model.Ref]Instance{}
	for _, g := range groups {
		for _, in := range g.instances {
			instances[in.Ref] = in
		}
	}
	out := make([]store.ServiceState, 0, len(states))
	for _, st := range states {
		in, known := instances[st.Ref]
		if !known { // its file is gone, or no longer declares it: the state stays until the operator removes the service
			out = append(out, st)
			continue
		}
		ct := in.Container()
		if ct == nil || st.Container == "" {
			out = append(out, st)
			continue
		}
		if !in.Enabled() {
			out = append(out, st) // a stopped service has its own route, whatever its container is
			continue
		}
		reps := st.Replicas()
		running, moved, gone := false, false, 0
		for i := range reps {
			det, err := e.eng.Inspect(ctx, reps[i].Container)
			if docker.IsNotFound(err) {
				gone++
				continue
			}
			if err != nil {
				return nil, err
			}
			if !det.State.Running {
				continue
			}
			running = true
			// The engine may have given a restarted container another host port: what the container publishes says where it
			// listens. The file only names which of its ports to look for, and a file changed since the container started
			// (another network, another port) describes the next deployment: until then the container keeps serving where it
			// was recorded, rather than losing its route.
			if cp := containerPort(ct); len(hostPortsOf(ct.Run)) == 0 && cp > 0 {
				if p := hostPortIn(det, cp); p != 0 && p != reps[i].HostPort {
					reps[i].HostPort, moved = p, true
				}
			}
		}
		if !running {
			if e.SwapOpen(st.Ref) {
				out = append(out, st)
				continue
			}
			what := "a container of a service is not serving; its routes have no upstream"
			if gone == len(reps) {
				what = "a container of a service is gone; its routes have no upstream"
			}
			e.log.Warn(what, "service", st.Ref.String(), "container", strings.Join(containerNames(st), ", "))
			continue
		}
		if moved {
			st.HostPort, st.Others = reps[0].HostPort, reps[1:]
			if err := e.st.SetServiceState(ctx, st, e.now()); err != nil {
				return nil, err
			}
		}
		out = append(out, st)
	}
	return out, nil
}

// hostPortIn is the host port a container port is published on, 0 when it is not.
func hostPortIn(det *docker.Detail, containerPort int) int {
	for _, p := range det.Ports {
		if int(p.PrivatePort) == containerPort && p.Type == "tcp" && p.PublicPort != 0 {
			return int(p.PublicPort)
		}
	}
	return 0
}

// Reconcile makes the proxy match reality. Docker may hand a restarted container a different random host port, and a
// container can be gone, so the description is rebuilt from what the engine reports and pushed when it changed, or when
// the proxy itself lost what the agent had put there.
func (e *Engine) Reconcile(ctx context.Context) error {
	if e.proxyDriver() == nil {
		return nil
	}
	if err := e.lookAtReplicas(ctx); err != nil {
		return err
	}
	e.px.mu.Lock()
	defer e.px.mu.Unlock()
	// The proxy may have been taken away while this waited for the lock.
	drv := e.proxyDriver()
	if drv == nil {
		return nil
	}

	states, err := e.liveStates(ctx)
	if err != nil {
		return err
	}
	if states == nil {
		states = []store.ServiceState{}
	}
	d, _, err := e.desired(ctx, desiredOpts{states: states})
	if err != nil {
		return err
	}
	e.reportClosed(d)
	// Drift means the proxy lost what *this* agent had put there: the live configuration is compared with the one applied
	// last, not with the new one (a change of a file makes those differ, and that is no drift). Before the first apply of
	// the process there is nothing to have lost: a proxy that serves something else is simply not configured yet.
	hadApplied := e.px.appliedSet
	same := hadApplied && reflect.DeepEqual(d, e.px.applied)
	drifted := hadApplied && drv.Drifted(ctx, e.px.applied)
	if same && !drifted {
		e.px.driftSince = time.Time{}
		return nil
	}
	if err := drv.Apply(ctx, d); err != nil {
		return err
	}
	e.px.applied, e.px.appliedSet = d, true
	if drifted {
		e.reportDrift(len(d.Vhosts))
	} else {
		e.px.driftSince = time.Time{}
	}
	e.log.Info("proxy updated", "vhosts", len(d.Vhosts), "drifted", drifted)
	return nil
}

// reportDrift tells the operator that the proxy no longer served what the agent had applied, and that the agent put it
// back. A drift that lasts (a proxy that loses the configuration at every reconcile, something that rewrites it) is said
// once per driftSilence, not at every run of the reconciler.
func (e *Engine) reportDrift(vhosts int) {
	now := e.now()
	if !e.px.driftSince.IsZero() && now.Sub(e.px.driftSince) < driftSilence {
		return
	}
	e.px.driftSince = now
	e.emit(notify.Event{
		Type: "proxy.drifted", Severity: notify.SeverityWarning,
		Title:   "The proxy no longer served what the agent had applied",
		Message: fmt.Sprintf("Something changed the proxy's configuration, or it restarted empty. The agent applied its %d host(s) again, so the services answer; look at what changed it (a manual edit, another tool, a restart of the container).", vhosts),
	})
}

// RunReconciler calls EnforceStopped and Reconcile every interval until ctx ends.
func (e *Engine) RunReconciler(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	var last, lastStop string
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			// The services the file stops first: the route that follows then says so about a container that is down.
			if err := e.EnforceStopped(ctx); err != nil && ctx.Err() == nil && err.Error() != lastStop {
				e.log.Warn("could not stop a container of a service that is stopped (said once while the cause is the same)", "err", err)
				lastStop = err.Error()
			} else if err == nil {
				lastStop = ""
			}
			err := e.Reconcile(ctx)
			if ctx.Err() == nil {
				e.logReconcile(&last, err)
			}
		}
	}
}

// logReconcile says a failing reconcile once, not at every tick: a cause that lasts would otherwise fill the log with the
// same line every few seconds. A different failure is said again, and so is the recovery.
func (e *Engine) logReconcile(last *string, err error) {
	switch {
	case err == nil && *last != "":
		e.log.Info("proxy reconcile recovered")
		*last = ""
	case err != nil && err.Error() != *last:
		e.log.Warn("proxy reconcile failed (said once while the cause is the same)", "err", err)
		*last = err.Error()
	}
}

// RouteView is one rule of the proxy with what the engine knows about the service behind it.
type RouteView struct {
	proxy.RouteView
	// Service is the service the rule sends visitors to, the zero Ref for a redirect or a fixed address.
	Service model.Ref `json:"service"`
	// Version is what serves behind the rule, Label how people name it (a tag, a short commit), Container where,
	// UpdatedAt since when.
	Version   string    `json:"version,omitempty"`
	Label     string    `json:"version_label,omitempty"`
	Container string    `json:"container,omitempty"`
	UpdatedAt time.Time `json:"updated_at"`
	// Running tells whether the serving container is up right now; true for what is not a container.
	Running bool `json:"running"`
}

// Unrouted is a service a route targets that has nothing to answer with yet.
type Unrouted struct {
	Service model.Ref `json:"service"`
	Hosts   []string  `json:"hosts"`
	Reason  string    `json:"reason"`
}

// ProxyView is the read-only answer to "what is exposed, and where does it go".
type ProxyView struct {
	proxy.Inspection
	Routes   []RouteView `json:"routes"`
	Unrouted []Unrouted  `json:"unrouted"`
}

// View describes the reverse proxy: every rule with the version it serves, what the agent generates for them, and
// whether the proxy serves exactly that. It returns nil when the server has no proxy. Nothing is applied.
func (e *Engine) View(ctx context.Context) (*ProxyView, error) {
	drv := e.proxyDriver()
	if drv == nil {
		return nil, nil
	}
	states, err := e.st.ServiceStates(ctx, "")
	if err != nil {
		return nil, err
	}
	byRef := make(map[model.Ref]store.ServiceState, len(states))
	for _, s := range states {
		byRef[s.Ref] = s
	}
	e.px.mu.Lock()
	d, refs, err := e.desired(ctx, desiredOpts{states: states})
	e.px.mu.Unlock()
	if err != nil {
		return nil, err
	}
	view := &ProxyView{Inspection: redact(drv.Inspect(ctx, d), d), Routes: []RouteView{}, Unrouted: []Unrouted{}}
	seen := map[string]int{}
	for _, rv := range view.Inspection.Routes {
		i := seen[rv.VhostID]
		seen[rv.VhostID]++
		out := RouteView{RouteView: rv, Running: true}
		if list := refs[rv.VhostID]; i < len(list) {
			out.Service = list[i]
		}
		if st, ok := byRef[out.Service]; ok {
			out.Version, out.Label, out.Container, out.UpdatedAt = st.Version, versionOf(st.Version), st.Container, st.UpdatedAt
			if st.Container != "" && rv.Kind == proxy.KindUpstream {
				out.Running = false // when none runs the reconciler drops the route, and the view says so meanwhile
				for _, name := range containerNames(st) {
					det, err := e.eng.Inspect(ctx, name)
					if err != nil && !docker.IsNotFound(err) {
						return nil, err
					}
					out.Running = out.Running || err == nil && det.State.Running
				}
			}
		}
		view.Routes = append(view.Routes, out)
	}

	groups, err := e.groups(ctx)
	if err != nil {
		return nil, err
	}
	for _, g := range groups {
		for _, route := range g.env.Routes {
			for _, name := range uniqueTargets(route) {
				in, ok := g.instances[name]
				if !ok || !in.Enabled() {
					continue
				}
				if _, deployed := byRef[in.Ref]; !deployed && len(hostPortsOf(containerRun(in))) == 0 {
					view.Unrouted = append(view.Unrouted, Unrouted{Service: in.Ref, Hosts: nonNil(route.AllHosts()), Reason: "never deployed"})
				}
			}
		}
	}
	sort.SliceStable(view.Unrouted, func(i, j int) bool { return view.Unrouted[i].Service.String() < view.Unrouted[j].Service.String() })
	return view, nil
}

func containerRun(in Instance) *model.Run {
	if ct := in.Container(); ct != nil {
		return ct.Run
	}
	return nil
}

// uniqueTargets lists the services a route targets, each once.
func uniqueTargets(r model.Route) []string {
	var out []string
	for _, n := range routeTargets(r) {
		if !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	return out
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

// redact takes out of the configuration an inspection shows what must not leave the server: the hash of every password
// of a protected route, and the path of the private key of every certificate (the certificate's name stands for it: a
// path says where a secret lives, and the view is for the operator's eyes, not for the disk layout).
func redact(in proxy.Inspection, d proxy.Desired) proxy.Inspection {
	var pairs []string
	replace := func(secret, by string) {
		if secret == "" {
			return
		}
		from, _ := json.Marshal(secret)
		to, _ := json.Marshal(by)
		pairs = append(pairs, string(from), string(to))
	}
	for _, c := range d.Platform.Certificates {
		replace(c.KeyFile, c.Name)
	}
	for _, v := range d.Vhosts {
		if v.Auth == nil {
			continue
		}
		for _, u := range v.Auth.Users {
			replace(u.Hash, "[redacted]")
		}
	}
	r := strings.NewReplacer(pairs...)
	in.Generated, in.Config = r.Replace(in.Generated), r.Replace(in.Config)
	return in
}
