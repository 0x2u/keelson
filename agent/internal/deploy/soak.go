package deploy

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
)

// soakCheck is one page requested during the soak.
type soakCheck struct {
	path   string
	status int // 0: any 2xx or 3xx
	// port is the container port asked, 0 for the port the service listens on.
	port int
}

// soakChecks are the pages the soak requests: the HTTP health probe's, then each verify path.
func soakChecks(run *model.Run) []soakCheck {
	if run == nil {
		return nil
	}
	var out []soakCheck
	p := run.HealthSpec().Probe()
	if p.Kind == model.ProbeHTTP {
		out = append(out, soakCheck{path: p.Path, status: p.Status, port: p.Port})
	}
	for _, v := range run.Verify {
		if p.Kind == model.ProbeHTTP && v.Path == p.Path && v.Status == p.Status && p.Port == 0 {
			continue
		}
		out = append(out, soakCheck{path: v.Path, status: v.Status})
	}
	return out
}

// watch looks at the new version for wait, after the traffic switched to it, and fails when it is not fit to keep. Every
// round it looks at the container (still running, not restarting, not unhealthy) and requests the health path and each
// verify path on 127.0.0.1:<port>; a request that fails is asked once more at once before it counts, because one dropped
// packet must not undo a good deployment. It then looks at what the visitors were answered since they were sent to the new
// version (visitors.go). It always makes a round at the start and one at the end. When the service has
// an analysis, each of its metrics is asked of Prometheus every interval (see gateRound) and a metric that is out of
// bounds failure_limit times in a row ends the watch as a failure. A nil return means the new version held. label says
// which watch it is ("canary 10%: " for a step of a canary) and is put before its events; w is its part of the roll out
// (startWatch began it), which shows each round and how the watch ended. Gates are made afresh, so a step is judged by its
// own evaluations.
//
// What the pages show is what 127.0.0.1 sees: the service, not Cloudflare, the proxy or DNS. The visitors are seen by the
// proxy.
func (e *Engine) watch(ctx context.Context, r *Run, live []target, wait time.Duration, label string, w *apitypes.RolloutWatch) (err error) {
	defer func() {
		r.endPeriod(&w.RolloutPeriod, err)
		if err != nil {
			w.Error = clip(err.Error())
		}
	}()
	run := r.Container().Run
	checks := soakChecks(run)
	an := analysisOf(r.Container())
	gates := e.newGates(r, live[0].name)
	r.Log.Info("%swatching the new version for %s (%s)", label, wait, describeChecks(checks, gates))
	deadline := e.now().Add(wait)
	round := func() error {
		if err := e.soakRound(ctx, r, live, checks, w); err != nil {
			return err
		}
		if r.visitors != nil {
			if err := r.visitors.round(r, &w.Checks[len(w.Checks)-1]); err != nil {
				return err
			}
		}
		w.Rounds++
		r.rolloutProgress()
		return e.gateRound(ctx, r, an, gates, false)
	}
	for {
		if err := round(); err != nil {
			return err
		}
		left := deadline.Sub(e.now())
		if left <= 0 {
			break
		}
		step := min(e.soakEvery, left)
		if at := nextGate(gates); !at.IsZero() {
			// wake up when a metric is due, so that its evaluations fall on its interval and the last one on the deadline
			step = max(min(step, at.Sub(e.now())), time.Millisecond)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(step):
		}
		if !e.now().Before(deadline) {
			if err := round(); err != nil {
				return err
			}
			break
		}
	}
	// A metric whose first evaluation would have come after the end is still judged once.
	if err := e.gateRound(ctx, r, an, gates, true); err != nil {
		return err
	}
	if len(gates) > 0 {
		r.Log.Info("metrics: %s", summarizeGates(gates))
	}
	if r.visitors != nil {
		r.Log.Info("visitors: %s", w.Checks[len(w.Checks)-1].Last)
	}
	r.Log.Info("%sthe new version held for the full %s (%d checks of %s)", label, wait, w.Rounds, describeChecks(checks, gates))
	return nil
}

func describeChecks(checks []soakCheck, gates []*metricGate) string {
	parts := []string{"the container"}
	if len(checks) > 0 {
		paths := make([]string, len(checks))
		for i, c := range checks {
			paths[i] = c.path
		}
		parts = append(parts, strings.Join(paths, ", "))
	}
	if len(gates) > 0 {
		parts = append(parts, "metrics "+describeGates(gates))
	}
	if len(parts) == 1 {
		return "the container only"
	}
	return parts[0] + " and " + strings.Join(parts[1:], " and ")
}

// soakRound is one round of a watch: the container, then each page, of every replica; w shows what each one found.
func (e *Engine) soakRound(ctx context.Context, r *Run, live []target, checks []soakCheck, w *apitypes.RolloutWatch) error {
	if err := eachTarget(live, func(t target) error { return e.soakContainer(ctx, t) }); err != nil {
		r.looked(&w.Checks[0], apitypes.RolloutFailed, err.Error())
		return err
	}
	r.looked(&w.Checks[0], apitypes.RolloutPassed, "running")
	for i, c := range checks {
		if err := eachTarget(live, func(t target) error { return e.soakPage(ctx, t, c) }); err != nil {
			r.looked(&w.Checks[i+1], apitypes.RolloutFailed, err.Error())
			return err
		}
		r.looked(&w.Checks[i+1], apitypes.RolloutPassed, "answers as expected")
	}
	return nil
}

// eachTarget looks at every container of the new version together, and names the first that fails when there are several.
func eachTarget(live []target, look func(target) error) error {
	if len(live) == 1 {
		return look(live[0])
	}
	for i, err := range each(live, look) {
		if err != nil {
			return &replicaError{live[i].name, err}
		}
	}
	return nil
}

// soakContainer looks at the container itself.
func (e *Engine) soakContainer(ctx context.Context, t target) error {
	det, err := e.eng.Inspect(ctx, t.name)
	if err != nil {
		return fmt.Errorf("look at %s: %w", t.name, err)
	}
	switch st := det.State; {
	case st.Restarting:
		return fmt.Errorf("the new container is restarting in a loop (exit code %d)", st.ExitCode)
	case !st.Running:
		return fmt.Errorf("the new container exited with code %d", st.ExitCode)
	case st.Health == "unhealthy":
		return errors.New("the new container reported unhealthy")
	}
	return nil
}

// soakPage requests one page, once more when it fails before it counts.
func (e *Engine) soakPage(ctx context.Context, t target, c soakCheck) error {
	port := t.hostPortOf(c.port)
	if port == 0 {
		return fmt.Errorf("%s: the container does not publish the port it is asked on", c.path)
	}
	url := fmt.Sprintf("http://127.0.0.1:%d%s", port, c.path)
	err := e.httpCheck(ctx, url, c.status)
	if err != nil && ctx.Err() == nil {
		err = e.httpCheck(ctx, url, c.status)
	}
	if err != nil {
		return fmt.Errorf("%s: %w", c.path, err)
	}
	return nil
}
