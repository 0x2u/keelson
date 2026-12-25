package deploy

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"strconv"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// A service with several replicas runs that many copies of one container on this server, behind the proxy, which shares
// the visitors between them. They are made, switched, watched and removed together: a deployment is one version, and
// a version serves with all its replicas or not at all. What happens to one of them afterwards (it crashes, it stops
// answering) is not the service's end: it is taken out of the rotation until it answers again.

const (
	// replicaMisses is how many looks in a row a replica must fail before it gets no more visitors: one slow answer is no
	// reason to send its share to the others.
	replicaMisses = 2
	// replicaLook bounds one look at a replica.
	replicaLook = 2 * time.Second
	// parallelReplicas bounds the replicas looked at together.
	parallelReplicas = 8
)

// replicaNames are the names of n replicas of a deployment: the first has the name a single container would have.
func replicaNames(first string, n int) []string {
	out := []string{first}
	for i := 2; i <= n; i++ {
		out = append(out, first+"-"+strconv.Itoa(i))
	}
	return out
}

// replicaError is the failure of one replica: its output is the one that says why.
type replicaError struct {
	name string
	err  error
}

func (e *replicaError) Error() string { return e.name + ": " + e.err.Error() }
func (e *replicaError) Unwrap() error { return e.err }

// failedReplica is the container a failure is about: the replica it names, else first.
func failedReplica(cause error, first string) string {
	if re := (*replicaError)(nil); errors.As(cause, &re) {
		return re.name
	}
	return first
}

// startReplicas starts the other replicas of a version whose first one is fit to serve, all together, and waits for each
// to be as fit. The first that fails ends the wait of the others.
func (c *containerActivator) startReplicas(ctx context.Context, r *Run, specs []docker.ContainerSpec, check *apitypes.RolloutCheck) ([]target, error) {
	e, run := c.e, r.Container().Run
	r.Log.Info("starting %d more replicas", len(specs))
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	type result struct {
		i   int
		t   target
		err error
	}
	done := make(chan result, len(specs))
	for i, spec := range specs {
		go func() {
			t, err := func() (target, error) {
				if _, err := e.eng.Create(ctx, spec); err != nil {
					return target{}, fmt.Errorf("create container: %w", err)
				}
				if err := e.eng.Start(ctx, spec.Name); err != nil {
					return target{}, fmt.Errorf("start container: %w", err)
				}
				return e.waitReplica(ctx, run, spec.Name)
			}()
			done <- result{i, t, err}
		}()
	}
	out := make([]target, len(specs))
	ready := 0
	var first error
	for range specs { // every one is waited for: a container created after the failure must not outlive its removal
		res := <-done
		switch {
		case res.err == nil:
			out[res.i] = res.t
			ready++
			r.looked(check, apitypes.RolloutRunning, fmt.Sprintf("%d of %d fit to serve", ready, len(specs)))
			r.rolloutProgress()
		case first == nil:
			first = &replicaError{specs[res.i].Name, res.err}
			cancel()
		}
	}
	if first != nil {
		return nil, first
	}
	return out, nil
}

// waitReplica waits until a container of the service that has just started is fit to serve, as a new version is: stable,
// then the probe of the file.
func (e *Engine) waitReplica(ctx context.Context, run *model.Run, name string) (target, error) {
	h := run.HealthSpec()
	if err := e.waitStable(ctx, h, name, func(string) {}); err != nil {
		return target{}, err
	}
	t, err := e.targetOf(ctx, name, run, 0)
	if err != nil {
		return target{}, err
	}
	what, ask, err := e.probeOf(run, t)
	if err != nil || ask == nil {
		return t, err
	}
	return t, e.probeUntil(ctx, h, what, ask, func(error) {})
}

// each runs do for every item, all together, and returns the errors in the order of the items.
func each[T any](items []T, do func(T) error) []error {
	errs := make([]error, len(items))
	var wg sync.WaitGroup
	for i, item := range items {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs[i] = do(item)
		}()
	}
	wg.Wait()
	return errs
}

// containerNames are the containers of the state, the first one first.
func containerNames(st store.ServiceState) []string {
	var out []string
	for _, r := range st.Replicas() {
		out = append(out, r.Container)
	}
	return out
}

// present is st without the replicas whose container is gone; st itself when all are.
func (c *containerActivator) present(ctx context.Context, st store.ServiceState) (store.ServiceState, error) {
	if len(st.Others) == 0 {
		return st, nil
	}
	var kept []store.Replica
	for _, r := range st.Replicas() {
		if _, err := c.e.eng.Inspect(ctx, r.Container); err == nil {
			kept = append(kept, r)
		} else if !docker.IsNotFound(err) {
			return st, err
		}
	}
	return withReplicas(st, kept), nil
}

// withReplicas is st served by reps alone; st itself when there is none.
func withReplicas(st store.ServiceState, reps []store.Replica) store.ServiceState {
	if len(reps) == 0 || len(reps) == len(st.Others)+1 {
		return st
	}
	st.Container, st.HostPort, st.Others = reps[0].Container, reps[0].HostPort, reps[1:]
	return st
}

// ---- rotation -------------------------------------------------------------------------------------------------------

// inRotation is st without the replicas that get no visitor: those that failed their last looks, and one that is being
// restarted. When none is left all stay: a health page that fails everywhere (a database that is down) must not turn a
// service that answers badly into one that does not answer at all. The caller holds px.mu.
func (e *Engine) inRotation(st store.ServiceState) store.ServiceState {
	if len(st.Others) == 0 {
		return st
	}
	var in []store.Replica
	for _, r := range st.Replicas() {
		if r.HostPort != 0 && e.px.misses[r.Container] < replicaMisses && !e.px.aside[r.Container] {
			in = append(in, r)
		}
	}
	return withReplicas(st, in)
}

// setAside takes a replica out of the rotation, or puts it back, and tells the proxy.
func (e *Engine) setAside(ctx context.Context, name string, aside bool) error {
	e.px.mu.Lock()
	if e.px.aside == nil {
		e.px.aside = map[string]bool{}
	}
	if aside {
		e.px.aside[name] = true
	} else {
		delete(e.px.aside, name)
		delete(e.px.misses, name) // it has just been seen healthy, or its next looks will tell
	}
	e.px.mu.Unlock()
	return e.Reconcile(ctx)
}

// lookAtReplicas looks at the replicas of every service that has several, and counts for each how many looks in a row it
// failed. The probes run outside px.mu: a replica that hangs must not hold up a switch.
func (e *Engine) lookAtReplicas(ctx context.Context) error {
	states, err := e.st.ServiceStates(ctx, "")
	if err != nil {
		return err
	}
	type look struct {
		run  *model.Run
		ref  model.Ref
		name string
		err  error
	}
	var looks []*look
	for _, st := range states {
		if len(st.Others) == 0 {
			continue
		}
		in, err := e.instance(ctx, st.Ref)
		if err != nil || !in.Enabled() || in.Container() == nil {
			continue // its file is gone, or stops it: there is nobody to judge it for
		}
		for _, name := range containerNames(st) {
			looks = append(looks, &look{run: in.Container().Run, ref: st.Ref, name: name})
		}
	}
	e.px.mu.Lock()
	aside := maps.Clone(e.px.aside)
	e.px.mu.Unlock()
	slots := make(chan struct{}, parallelReplicas)
	var wg sync.WaitGroup
	for _, l := range looks {
		wg.Add(1)
		slots <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-slots }()
			l.err = e.lookAt(ctx, l.run, l.name)
		}()
	}
	wg.Wait()
	if ctx.Err() != nil {
		return ctx.Err() // cut short, the looks say nothing about the replicas
	}

	e.px.mu.Lock()
	defer e.px.mu.Unlock()
	misses := make(map[string]int, len(looks))
	for _, l := range looks {
		if aside[l.name] || e.px.aside[l.name] {
			continue // it is being restarted: not answering is expected of it
		}
		before := e.px.misses[l.name]
		switch {
		case l.err == nil:
			if before >= replicaMisses {
				e.log.Info("a replica answers again: it gets visitors", "service", l.ref.String(), "container", l.name)
			}
		default:
			n := before + 1
			if errors.Is(l.err, errNotUp) {
				n = max(n, replicaMisses) // nothing there to answer: no need of a second look
			}
			misses[l.name] = min(n, replicaMisses)
			if n >= replicaMisses && before < replicaMisses {
				e.log.Warn("a replica does not answer: its visitors go to the others", "service", l.ref.String(), "container", l.name, "err", l.err)
			}
		}
	}
	e.px.misses = misses
	return nil
}

// errNotUp says a replica is not running at all.
var errNotUp = errors.New("it is not running")

// lookAt looks at one replica once: the container, then the HTTP or TCP probe of the file. A command to run in the
// container is not worth its cost every few seconds.
func (e *Engine) lookAt(ctx context.Context, run *model.Run, name string) error {
	ctx, cancel := context.WithTimeout(ctx, replicaLook)
	defer cancel()
	det, err := e.eng.Inspect(ctx, name)
	if err != nil {
		if docker.IsNotFound(err) {
			return errNotUp
		}
		return err
	}
	h := run.HealthSpec().Probe()
	switch {
	case !det.State.Running || det.State.Restarting:
		return errNotUp
	case h.Kind != model.ProbeNone && det.State.Health == "unhealthy":
		return errors.New("its health check fails")
	case h.Kind != model.ProbeHTTP && h.Kind != model.ProbeTCP:
		return nil
	}
	t, err := e.targetOf(ctx, name, run, 0)
	if err != nil {
		return err
	}
	_, ask, err := e.probeOf(run, t)
	if err != nil {
		return nil // the file asks another port since the container started: it describes the next deployment
	}
	return ask(ctx)
}

// ---- what the service looks like ------------------------------------------------------------------------------------

// Replica is one of the containers of a service that has several, as it is now.
type Replica struct {
	Container string
	State     ReplicaState
	ExitCode  int
}

// ReplicaState says whether a replica serves.
type ReplicaState string

// The states of a replica. Only one that serves gets visitors, unless none does.
const (
	ReplicaServing    ReplicaState = "serving"
	ReplicaFailing    ReplicaState = "failing" // it runs, and its health check or its probe fails
	ReplicaRestarting ReplicaState = "restarting"
	ReplicaStopped    ReplicaState = "stopped"
	ReplicaGone       ReplicaState = "gone"
)

// replicaOf judges one replica from its container (nil: gone).
func (e *Engine) replicaOf(name string, det *docker.Detail) Replica {
	out := Replica{Container: name, State: ReplicaServing}
	if det == nil {
		out.State = ReplicaGone
		return out
	}
	out.ExitCode = det.State.ExitCode
	e.px.mu.Lock()
	missing := e.px.misses[name] >= replicaMisses
	e.px.mu.Unlock()
	switch {
	case det.State.Restarting:
		out.State = ReplicaRestarting
	case !det.State.Running:
		out.State = ReplicaStopped
	case det.State.Health == "unhealthy" || missing:
		out.State = ReplicaFailing
	}
	return out
}

// serving is how many of the replicas serve.
func serving(replicas []Replica) int {
	n := 0
	for _, r := range replicas {
		if r.State == ReplicaServing {
			n++
		}
	}
	return n
}

// ServingReplicas is how many replicas serve, 0 for a service that has one container.
func (s ServiceStatus) ServingReplicas() int { return serving(s.Replicas) }

// Short says, for a service that serves with fewer replicas than it has, how many are missing; "" otherwise.
func (s Serving) Short() string {
	ready, total := serving(s.Replicas), len(s.Replicas)
	if ready == 0 || ready == total {
		return ""
	}
	return fmt.Sprintf("Only %d of its %d replicas serve", ready, total)
}

// ---- start, stop, restart -------------------------------------------------------------------------------------------

// rollingShare is how many of n replicas are restarted together: a quarter, one at least.
func rollingShare(n int) int { return max(1, n/4) }

// restartReplicas restarts the replicas a few at a time: each group leaves the rotation, restarts, and is fit to serve
// again before the next one goes. The first that does not come back stops there: the others keep serving.
func (c *containerActivator) restartReplicas(ctx context.Context, in Instance, names []string) error {
	run := in.Container().Run
	share := rollingShare(len(names))
	for len(names) > 0 {
		group := names[:min(share, len(names))]
		names = names[len(group):]
		for _, err := range each(group, func(name string) error { return c.restartReplica(ctx, run, name) }) {
			if err != nil {
				return err
			}
		}
	}
	return nil
}

func (c *containerActivator) restartReplica(ctx context.Context, run *model.Run, name string) error {
	e := c.e
	if err := e.setAside(ctx, name, true); err != nil {
		e.log.Warn("could not take a replica out of the proxy before its restart", "container", name, "err", err)
	}
	defer func() {
		cctx, cancel := cleanupContext(ctx)
		defer cancel()
		if err := e.setAside(cctx, name, false); err != nil {
			e.log.Warn("could not put a replica back in the proxy", "container", name, "err", err)
		}
	}()
	if err := e.eng.Stop(ctx, name, int(run.Stop().Seconds())); err != nil {
		return fmt.Errorf("stop %s: %w", name, err)
	}
	if err := e.eng.Start(ctx, name); err != nil {
		return fmt.Errorf("start %s: %w", name, err)
	}
	if _, err := e.waitReplica(ctx, run, name); err != nil {
		return &replicaError{name, err}
	}
	return nil
}
