package deploy

import (
	"context"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// A deployment has no single deadline: each step has its own budget, and none can use up what another needs. A slow pull
// leaves the health gate all its time, and a twenty minute backup step is cut at its own timeout, not at a global one.
const (
	// pullTimeout bounds one pull (or the check that a local image is there).
	pullTimeout = 15 * time.Minute
	// cleanupTimeout bounds what undoes a failed step (removing the new container, switching the proxy back, restoring
	// the previous container): it runs on a context of its own, so that a deadline that has passed never leaves a
	// half-replaced service behind.
	cleanupTimeout = 2 * time.Minute
	// probeTimeout is the timeout of one request of a probe: a soak round asks each path up to twice.
	probeTimeout = 3 * time.Second
)

// cleanupContext returns a context that is not cancelled with ctx, nor expired when ctx is: cleanup must always run.
func cleanupContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), cleanupTimeout)
}

// restoreContext is the context of putting the previous container back in service: it does not end with the deployment's
// own (which may be the very thing that expired), and allows for the wait for the restored container's health.
func restoreContext(ctx context.Context, run *model.Run) (context.Context, context.CancelFunc) {
	h := run.HealthSpec()
	return context.WithTimeout(context.WithoutCancel(ctx), h.Wait()+h.Stable()+run.Stop()+cleanupTimeout)
}

// healthBudget is the time the new container has to start and pass the health gate: the wait for health and the
// stability that follows it, the probe, and, for a service replaced in place, the same again for the previous container
// that comes back; plus the grace periods of the stops involved and the cleanup.
func healthBudget(run *model.Run) time.Duration {
	h := run.HealthSpec()
	wait := h.Wait() + h.Stable()
	return 2*wait + h.Wait() + 2*run.Stop() + cleanupTimeout
}

// soakBudget is the time from the traffic switch to the end of the deployment: the drain, the soak with its last round
// of requests, the stop of the previous container or the way back to it, and the cleanup. With a canary it also holds the
// steps, each watched like a soak (a canary is judged from its first step on, so its time is part of this phase).
func soakBudget(run *model.Run, strategy string) time.Duration {
	rounds := time.Duration(len(soakChecks(run))+1) * 2 * probeTimeout
	if run != nil && run.Analysis != nil {
		// a round that is late for the deadline still asks each metric once more: the budget holds two slow rounds
		rounds += time.Duration(len(run.Analysis.Metrics)) * 2 * metricTimeout
	}
	watches := time.Duration(1)
	var canary time.Duration
	if run != nil && run.Canary != nil {
		watches += time.Duration(len(run.Canary.Steps))
		canary = run.Canary.Duration()
	}
	return run.DrainFor(strategy) + run.SoakFor(strategy) + canary + watches*rounds + 2*run.Stop() + cleanupTimeout
}
