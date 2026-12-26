package deploy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/store"
)

// stateDetail is the JSON kept in the state of a container service, next to the container and its port. Adopted marks a
// container keelson did not make and manages as it runs (AdoptInPlace): it has no labels, and is known by its name and
// its id.
type stateDetail struct {
	Digest   string `json:"digest,omitempty"`
	Strategy string `json:"strategy,omitempty"`
	Built    bool   `json:"built,omitempty"`
	Adopted  bool   `json:"adopted,omitempty"`
	ID       string `json:"id,omitempty"`
	Follows  string `json:"follows,omitempty"`
}

// Activate puts the new version into service with the strategy of the service: blue/green behind the proxy (switch), or
// in place (replace). A replace that starts the new container first is the same dance without the proxy's extras (no
// canary, drain or soak): the new container beside the old one, then the old one goes.
func (c *containerActivator) Activate(ctx context.Context, r *Run) (Undo, error) {
	run := r.Container().Run
	strategy := run.EffectiveStrategy(r.Routed())
	r.Detail.Strategy = strategy
	if strategy == model.StrategySwitch || run.EffectiveOrder() == model.OrderStartFirst {
		return c.activateSwitch(ctx, r)
	}
	return c.activateReplace(ctx, r)
}

// stateOf is the state to record for the containers that now serve.
func (c *containerActivator) stateOf(r *Run, live []target) store.ServiceState {
	raw, _ := json.Marshal(stateDetail{Digest: r.Detail.Digest, Strategy: r.Detail.Strategy, Built: r.Detail.Built, Follows: r.Detail.Follows})
	st := store.ServiceState{Ref: r.Ref, Kind: "container", Version: r.Version, Container: live[0].name, HostPort: live[0].hostPort, Detail: raw}
	for _, t := range live[1:] {
		st.Others = append(st.Others, store.Replica{Container: t.name, HostPort: t.hostPort})
	}
	return st
}

// removeContainer stops and removes a container of the service, saying what it cannot do, and reports whether it is gone.
// A container that is not there is not an error.
func (c *containerActivator) removeContainer(ctx context.Context, ref model.Ref, log Log, name string, stop int) bool {
	if err := c.e.eng.Stop(ctx, name, stop); err != nil && !docker.IsNotFound(err) {
		log.Warn("could not stop %s: %v", name, err)
	}
	if err := c.e.discard(ctx, ref, name); err != nil && !docker.IsNotFound(err) {
		log.Warn("could not remove %s: %v", name, err)
		return false
	}
	return true
}

// errStays says a container could not be removed; removeContainer has said why.
var errStays = errors.New("the container stays")

// removeContainers is removeContainer for every replica of a version, together: their stop may take the whole
// stop_timeout. It reports whether all are gone.
func (c *containerActivator) removeContainers(ctx context.Context, ref model.Ref, log Log, names []string, stop int) bool {
	errs := each(names, func(name string) error {
		if !c.removeContainer(ctx, ref, log, name, stop) {
			return errStays
		}
		return nil
	})
	return errors.Join(errs...) == nil
}

// startNew creates and starts the container of the new version, waits for it to be stable, then runs the health probe of
// the file against it; then, of a service with replicas, it starts the others (specs after the first) the same way: the
// first one proves the version. It returns where each listens. The roll out shows each check as it goes; a failure is
// recorded by the caller, which knows what it does next.
func (c *containerActivator) startNew(ctx context.Context, r *Run, specs []docker.ContainerSpec, hostPort int) ([]target, error) {
	e := c.e
	spec := specs[0]
	if _, err := e.eng.Create(ctx, spec); err != nil {
		return nil, fmt.Errorf("create container: %w", err)
	}
	if err := e.eng.Start(ctx, spec.Name); err != nil {
		return nil, fmt.Errorf("start container: %w", err)
	}
	h := r.Container().Run.HealthSpec()
	ro := r.Detail.Rollout
	health := &apitypes.RolloutHealth{
		Status: apitypes.RolloutRunning, TimeoutSeconds: h.Wait().Seconds(), StartedAt: e.now().UTC(),
		Checks: []apitypes.RolloutCheck{{Name: "container", Status: apitypes.RolloutRunning}},
	}
	if p := h.Probe(); p.Kind == model.ProbeHTTP || p.Kind == model.ProbeTCP || p.Kind == model.ProbeExec {
		health.Checks = append(health.Checks, apitypes.RolloutCheck{Name: string(p.Kind) + " probe", Status: apitypes.RolloutPending})
	}
	if n := len(specs) - 1; n > 0 {
		health.Checks = append(health.Checks, apitypes.RolloutCheck{Name: "the other replicas", Status: apitypes.RolloutPending})
	}
	ro.Health = health
	r.slotTo(&ro.New, apitypes.SlotStarting)
	r.rolloutMoved(apitypes.RolloutNewStarted, 0, "")

	r.Log.Info("waiting for %s to become healthy", spec.Name)
	err := e.waitStable(ctx, h, spec.Name, func(what string) {
		r.looked(&health.Checks[0], apitypes.RolloutRunning, what)
		r.rolloutProgress()
	})
	var t target
	var others []target
	if err == nil {
		health.Checks[0].Status = apitypes.RolloutPassed
		t, err = e.targetOf(ctx, spec.Name, r.Container().Run, hostPort)
	}
	if err == nil {
		ro.New.HostPort = t.hostPort
		err = e.probe(ctx, r, t, health.Checks)
	}
	if err == nil && len(specs) > 1 {
		check := &health.Checks[len(health.Checks)-1]
		check.Status = apitypes.RolloutRunning
		if others, err = c.startReplicas(ctx, r, specs[1:], check); err == nil {
			check.Status = apitypes.RolloutPassed
		}
	}
	now := e.now().UTC()
	health.FinishedAt = &now
	if err != nil {
		health.Status = apitypes.RolloutFailed
		for i := range health.Checks {
			if ch := &health.Checks[i]; ch.Status != apitypes.RolloutPassed {
				ch.Status, ch.Last = apitypes.RolloutFailed, clip(err.Error())
				break
			}
		}
		return nil, err
	}
	health.Status = apitypes.RolloutPassed
	r.slotTo(&ro.New, apitypes.SlotHealthy)
	r.rolloutMoved(apitypes.RolloutNewHealthy, 0, "")
	r.Log.Info("%s is healthy", spec.Name)
	return append([]target{t}, others...), nil
}

// servingState returns what currently serves the service: its state or, on the very first deployment of a service whose
// container already runs under the service's name (typically left by docker compose), that container, adopted as the
// version to replace.
func (c *containerActivator) servingState(ctx context.Context, r *Run) (store.ServiceState, bool, error) {
	st, err := c.e.st.GetServiceState(ctx, r.Ref)
	if err == nil {
		return st, true, nil
	}
	if !errors.Is(err, store.ErrNotFound) {
		return store.ServiceState{}, false, err
	}
	name := r.Ref.Base()
	det, err := c.e.eng.Inspect(ctx, name)
	if docker.IsNotFound(err) {
		return store.ServiceState{}, false, nil
	}
	if err != nil {
		return store.ServiceState{}, false, err
	}
	if !det.State.Running {
		r.Log.Warn("container %s exists but is not running: leaving it alone", name)
		return store.ServiceState{}, false, nil
	}
	run := r.Container().Run
	port := 0
	if len(hostPortsOf(run)) > 0 {
		port = envPort(det.Env, run.PortEnvName())
	} else if cp := containerPortOf(run); cp > 0 {
		port = hostPortIn(det, cp)
	}
	r.Log.Info("adopting the running container %s (%s) as the version to replace", name, det.Image)
	return store.ServiceState{Ref: r.Ref, Kind: "container", Version: det.Image, Container: name, HostPort: port}, true, nil
}

// checkAdoption refuses, before anything runs (a migration included), a first deployment that would adopt a running
// container whose port it cannot read. On the host network the engine alternates between the two host ports and starts
// the new container on the one the old one does not use; without PORT in the old container's environment it would not
// know which that is, pick the first, and collide with it.
func (c *containerActivator) checkAdoption(ctx context.Context, r *Run) error {
	run := r.Container().Run
	hp := hostPortsOf(run)
	if len(hp) == 0 || run.EffectiveStrategy(r.Routed()) != model.StrategySwitch {
		return nil
	}
	_, err := c.e.st.GetServiceState(ctx, r.Ref)
	switch {
	case err == nil:
		return nil
	case !errors.Is(err, store.ErrNotFound):
		return err
	}
	name := r.Ref.Base()
	det, err := c.e.eng.Inspect(ctx, name)
	if docker.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if !det.State.Running || envPort(det.Env, run.PortEnvName()) != 0 {
		return nil
	}
	return fmt.Errorf("the running container %s does not set %s, so the port it listens on is unknown and the new one could not pick the other of the host ports %v without colliding with it: set %s in its environment and recreate it, or stop it before the first deployment", name, run.PortEnvName(), hp, run.PortEnvName())
}

// pickHostPort returns the port of the pair that the current container does not use.
func pickHostPort(ports []int, current int, hasCurrent bool) int {
	if hasCurrent && current == ports[0] {
		return ports[1]
	}
	return ports[0]
}

// envPort reads a port out of a container's KEY=VALUE environment, 0 if absent.
func envPort(env []string, key string) int {
	for _, e := range env {
		if v, ok := strings.CutPrefix(e, key+"="); ok {
			n, err := strconv.Atoi(v)
			if err == nil && n > 0 && n < 65536 {
				return n
			}
		}
	}
	return 0
}

// ---- switch: blue/green behind the proxy ----------------------------------------------------------------------------

// activateSwitch deploys a blue/green service. The new container starts beside the old one and has to become healthy
// while the old one keeps serving; only then does the proxy switch, and the old container stays until the deployment
// is final (Undo.Commit). A failure anywhere before the switch removes the new container and leaves the old version
// serving, untouched. A service with replicas has all of the new version's fit to serve before the switch.
func (c *containerActivator) activateSwitch(ctx context.Context, r *Run) (undo Undo, err error) {
	e := c.e
	run := r.Container().Run
	old, hadOld, err := c.servingState(ctx, r)
	if err != nil {
		return nil, err
	}
	if hadOld {
		if old, err = c.present(ctx, old); err != nil {
			return nil, err
		}
	}
	names := replicaNames(r.Ref.Base()+"-"+r.ID, r.Container().Copies())
	name := names[0]
	swapping := false
	fail := func(cause error) (Undo, error) {
		e.dropCanary(ctx, r.Ref) // no-op unless a canary is under way: no visitor may be sent to a container about to go
		r.Log.Error("new container failed: %v", cause)
		r.newFailed(cause)
		if r.Detail.Rollout.Traffic.To == apitypes.TrafficSplit {
			r.trafficBack()
		}
		e.recordOutput(r.ID, failedReplica(cause, name)) // before the container goes: its output is the cause
		cctx, cancel := cleanupContext(ctx)
		defer cancel()
		gone := true
		for _, name := range names {
			if err := e.discard(cctx, r.Ref, name); err != nil && !docker.IsNotFound(err) {
				r.Log.Warn("could not remove failed container %s: %v", name, err)
				gone = false
			}
		}
		if gone {
			r.rolloutMoved(apitypes.RolloutNewRemoved, 0, "")
		}
		if swapping {
			e.EndSwap(r.Ref)
		}
		if hadOld {
			r.Log.Info("the previous version (%s) is still serving", old.Version)
		}
		return nil, cause
	}

	// On the host network the engine picks the port: the one the old container does not use, so both can run at once.
	port := 0
	if hp := hostPortsOf(run); len(hp) > 0 {
		port = pickHostPort(hp, old.HostPort, hadOld)
		r.Log.Info("%s will listen on port %d (%s)", name, port, run.PortEnvName())
	}
	specs := make([]docker.ContainerSpec, len(names))
	for i, name := range names {
		if specs[i], err = c.containerSpec(r, name, port); err != nil {
			return nil, err
		}
	}
	r.beginRollout(model.OrderStartFirst, old, hadOld, name, port)
	r.visitors = e.newVisitorGate(ctx, r)
	sctx, cancel := context.WithTimeout(ctx, healthBudget(run))
	live, err := c.startNew(sctx, r, specs, port)
	cancel()
	if err != nil {
		return fail(err)
	}
	if r.Routed() && slices.ContainsFunc(live, func(t target) bool { return t.hostPort == 0 }) {
		return fail(fmt.Errorf("container port %d is not published on the host", containerPortOf(run)))
	}
	r.live = live
	t := live[0]

	bctx, cancelBudget := context.WithTimeout(ctx, soakBudget(run, r.Detail.Strategy))
	defer cancelBudget()
	if run != nil && run.Canary != nil {
		if hadOld {
			if err := c.rollout(bctx, r, live, old); err != nil {
				status, rerr := c.undoCanary(ctx, r, names, err)
				return nil, &Failure{Status: status, Err: rerr}
			}
		} else {
			r.Log.Info("nothing was serving before this version, so there are no visitors to share: the canary is skipped")
		}
	}

	r.Log.Info("switching traffic to %s", strings.Join(addressesOf(live), ", "))
	// From the switch until the end of the deployment the service is being replaced: it is not judged by the watcher.
	e.BeginSwap(r.Ref)
	swapping = true
	if err := e.switchTrafficFrom(bctx, c.stateOf(r, live), old.HostPort); err != nil {
		return fail(fmt.Errorf("switch traffic: %w", err))
	}
	r.Detail.Container, r.Detail.HostPort = name, t.hostPort
	r.Log.Info("traffic now goes to the new version")
	ro := r.Detail.Rollout
	r.trafficTo(apitypes.TrafficNew, 100)
	r.slotTo(&ro.New, apitypes.SlotServing)
	if hadOld {
		state := apitypes.SlotStandby
		if ro.Drain != nil {
			state = apitypes.SlotDraining
		}
		r.slotTo(ro.Previous, state)
	}
	r.rolloutMoved(apitypes.RolloutTrafficNew, 100, "")
	if hadOld {
		drain(bctx, r, run.DrainFor(r.Detail.Strategy))
	}
	return &switchUndo{c: c, r: r, names: names, old: old, hadOld: hadOld}, nil
}

// switchUndo is a blue/green activation that is not final yet: the previous container still runs.
type switchUndo struct {
	c      *containerActivator
	r      *Run
	names  []string
	old    store.ServiceState
	hadOld bool
}

// Revert is what a failure after the switch does. With a previous version still running, traffic goes back to it through
// the same proxy-and-state path as the forward switch, the new container is removed (its last output kept as events),
// and the deployment ends rolled back. Without one there is nothing to go back to: the new container stays and the
// deployment is reported as failed, so that nobody reads "succeeded" for a version that crashed.
func (u *switchUndo) Revert(ctx context.Context, cause error) (string, error) {
	e, r := u.c.e, u.r
	defer e.EndSwap(r.Ref)
	r.Log.Error("the new version failed after the switch: %v", cause)
	r.newFailed(cause)
	e.recordOutput(r.ID, failedReplica(cause, u.names[0])) // before the container goes: its output is the cause
	if !u.hadOld {
		r.Log.Warn("nothing was serving before this version, so there is no previous version to go back to: %s stays", strings.Join(u.names, ", "))
		return store.StatusFailed, fmt.Errorf("the new version failed and nothing was serving before it: %w", cause)
	}
	if !slices.ContainsFunc(containerNames(u.old), func(name string) bool { _, ok := e.containerRunning(ctx, name); return ok }) {
		r.Log.Error("the previous version (%s) is not running any more: traffic cannot go back to it", u.old.Version)
		r.slotTo(r.Detail.Rollout.Previous, apitypes.SlotStopped)
		r.rolloutMoved(apitypes.RolloutBackFailed, 0, "the previous version is not running any more")
		return store.StatusRollbackFailed, fmt.Errorf("the new version failed (%v) and the previous one is not running", cause)
	}
	r.Log.Warn("switching traffic back to the previous version (%s)", u.old.Version)
	if err := e.switchTraffic(ctx, u.old); err != nil {
		r.Log.Error("could not switch traffic back: %v", err)
		r.rolloutMoved(apitypes.RolloutBackFailed, 0, "could not switch traffic back: "+err.Error())
		return store.StatusRollbackFailed, fmt.Errorf("the new version failed (%v) and traffic could not go back: %w", cause, err)
	}
	r.Log.Info("traffic goes to the previous version again")
	r.trafficBack()
	if u.c.removeContainers(ctx, r.Ref, r.Log, u.names, int(r.Container().Run.Stop().Seconds())) {
		r.rolloutMoved(apitypes.RolloutNewRemoved, 0, "")
	}
	return store.StatusRolledBack, fmt.Errorf("the new version failed: %w", cause)
}

// Commit is the end of a blue/green deployment: the previous container is stopped and removed, and the images beyond
// keep_images go.
func (u *switchUndo) Commit(ctx context.Context) error {
	e, r := u.c.e, u.r
	defer e.EndSwap(r.Ref)
	var err error
	if u.hadOld && u.old.Container != u.names[0] {
		e.dropPrevious(ctx, r.Ref)
		old := containerNames(u.old)
		r.Log.Info("stopping previous container %s (%s)", strings.Join(old, ", "), u.old.Version)
		stop := int(r.Container().Run.Stop().Seconds())
		stopped := true
		for i, serr := range each(old, func(name string) error { return e.eng.Stop(ctx, name, stop) }) {
			if serr != nil && !docker.IsNotFound(serr) {
				r.Log.Warn("could not stop %s: %v", old[i], serr)
				stopped = false
			}
		}
		if stopped {
			r.slotTo(r.Detail.Rollout.Previous, apitypes.SlotStopped)
			r.rolloutMoved(apitypes.RolloutPrevStopped, 0, "")
		}
		for _, name := range old {
			if rerr := e.discard(ctx, r.Ref, name); rerr != nil && !docker.IsNotFound(rerr) && err == nil {
				err = fmt.Errorf("remove %s: %w", name, rerr)
			}
		}
	}
	u.c.pruneImages(ctx, r)
	return err
}

// addressesOf is where the containers of a version listen, as the proxy reaches them.
func addressesOf(live []target) []string {
	out := make([]string, len(live))
	for i, t := range live {
		out[i] = loopback(t.hostPort)
	}
	return out
}

func loopback(port int) string { return "127.0.0.1:" + strconv.Itoa(port) }

// rollout shares the visitors between the version that serves and the new one, a step at a time: each step gives the new
// version its share, then watches it (the container, the verify paths, the metrics) for the hold. It ends when the last
// step held; the caller then switches everything. An error is a step that failed, with the share it was at.
func (c *containerActivator) rollout(ctx context.Context, r *Run, live []target, old store.ServiceState) error {
	run := r.Container().Run
	ro := r.Detail.Rollout
	upstreams := addressesOf(live)
	for i, pct := range run.Canary.Steps {
		r.Log.Info("canary %d%%: %d%% of the visitors go to the new version, the others stay on %s", pct, pct, old.Version)
		canary := proxy.Canary{Upstream: upstreams[0], More: upstreams[1:], Percent: pct, Key: r.ID + "-" + strconv.Itoa(pct)}
		if err := c.e.setCanary(ctx, r.Ref, canary); err != nil {
			return fmt.Errorf("canary %d%%: share the traffic: %w", pct, err)
		}
		w := &ro.Canary[i] // beginRollout planned one per step
		r.trafficTo(apitypes.TrafficSplit, pct)
		if ro.New.State != apitypes.SlotServing {
			r.slotTo(&ro.New, apitypes.SlotServing)
		}
		r.startWatch(w)
		r.rolloutMoved(apitypes.RolloutTrafficSplit, pct, "")
		if err := c.e.watch(ctx, r, live, run.Canary.HoldFor(), fmt.Sprintf("canary %d%%: ", pct), w); err != nil {
			return fmt.Errorf("canary %d%%: %w", pct, err)
		}
	}
	r.Log.Info("the new version held at every step of the canary: it takes all the traffic")
	return nil
}

// undoCanary is what a failure during the canary does. The previous version never stopped and kept the visitors who were
// not sent to the new one: the proxy goes back to it alone, and the new container is removed (its last output kept as
// events). The deployment ends rolled back.
func (c *containerActivator) undoCanary(ctx context.Context, r *Run, names []string, cause error) (string, error) {
	r.Log.Error("the canary failed: %v", cause)
	r.newFailed(cause)
	c.e.recordOutput(r.ID, failedReplica(cause, names[0])) // before the container goes: its output is the cause
	cctx, cancel := cleanupContext(ctx)
	defer cancel()
	r.Log.Warn("sending every visitor back to the previous version")
	if err := c.e.endCanary(cctx, r.Ref); err != nil {
		r.Log.Error("could not take the new version out of the proxy: %v", err)
		r.rolloutMoved(apitypes.RolloutBackFailed, 0, "could not take the new version out of the proxy: "+err.Error())
		return store.StatusRollbackFailed, fmt.Errorf("the canary failed (%v) and the proxy could not be put back: %w", cause, err)
	}
	r.Log.Info("every visitor is on the previous version again")
	r.trafficBack()
	if c.removeContainers(cctx, r.Ref, r.Log, names, int(r.Container().Run.Stop().Seconds())) {
		r.rolloutMoved(apitypes.RolloutNewRemoved, 0, "")
	}
	return store.StatusRolledBack, fmt.Errorf("the canary failed: %w", cause)
}

// Verify watches the new version for the soak after the traffic switched to it. Only a blue/green deployment has one: the
// previous version is still running, so a version that fails here is put back. It reports false (nothing to watch) for a
// replacement in place and for a soak of zero.
func (c *containerActivator) Verify(ctx context.Context, r *Run) (bool, error) {
	run := r.Container().Run
	soak := run.SoakFor(r.Detail.Strategy)
	if soak <= 0 {
		return false, nil
	}
	vctx, cancel := context.WithTimeout(ctx, soakBudget(run, r.Detail.Strategy))
	defer cancel()
	w := r.Detail.Rollout.Soak // beginRollout planned it
	r.startWatch(w)
	r.rolloutMoved(apitypes.RolloutSoakStarted, 0, "")
	err := c.e.watch(vctx, r, r.live, soak, "", w)
	if err != nil {
		r.rolloutMoved(apitypes.RolloutSoakFailed, 0, "")
	} else {
		r.rolloutMoved(apitypes.RolloutSoakPassed, 0, "")
	}
	return true, err
}
