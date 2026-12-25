package deploy

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// restartGrace is what a start or a restart may take on top of the stop timeout.
const restartGrace = 30 * time.Second

// Recover must run once at startup, before deployments are accepted. A deployment still marked running was cut short by a
// crash or a restart: its activator looks at what really serves and ends it. What the crashed deployments left behind is
// swept, the proxy is made to match reality, and the deployments that waited for their turn take it again (those that wait
// for an approval go on waiting).
func (e *Engine) Recover(ctx context.Context) error {
	running, err := e.st.Running(ctx)
	if err != nil {
		return err
	}
	for _, dep := range running {
		if err := e.recoverOne(ctx, dep); err != nil {
			return err
		}
	}
	if err := e.sweep(ctx); err != nil {
		return err
	}
	if e.proxyDriver() != nil {
		if err := e.Reconcile(ctx); err != nil {
			// The proxy may simply not be up yet: the periodic reconcile retries.
			e.log.Warn("could not apply proxy routes at startup", "err", err)
		}
	}
	return e.resume(ctx)
}

// recoverOne ends one deployment found running.
func (e *Engine) recoverOne(ctx context.Context, dep store.Deployment) error {
	in, err := e.instance(ctx, dep.Ref)
	if err != nil {
		e.finishRecovered(ctx, nil, dep, store.StatusFailed, errors.New("interrupted: agent restarted, the service is not configured any more"), Instance{})
		return nil
	}
	a, err := e.activator(in)
	if err != nil {
		e.finishRecovered(ctx, nil, dep, store.StatusFailed, fmt.Errorf("interrupted: agent restarted: %w", err), in)
		return nil
	}
	status, cause := a.Recover(ctx, dep, in)
	if status == "" {
		return fmt.Errorf("recover deployment %s of %s: %w", dep.ID, dep.Ref, cause)
	}
	e.finishRecovered(ctx, a, dep, status, cause, in)
	return nil
}

// finishRecovered records how a recovered deployment ended. What serves is what the record says or, when it cannot say,
// what the activator reads from the running system.
func (e *Engine) finishRecovered(ctx context.Context, a Activator, dep store.Deployment, status string, cause error, in Instance) {
	msg := ""
	if cause != nil {
		msg = cause.Error()
	}
	cur, err := e.st.GetDeployment(ctx, dep.ID)
	if err != nil {
		cur = dep
	}
	serving, known := cur.ServingAfter(status)
	if !known && a != nil {
		if sv, err := a.Serving(ctx, in); err == nil {
			serving = sv.Version
		}
	}
	if err := e.st.Finish(ctx, dep.ID, status, msg, serving, e.now()); err != nil {
		e.log.Error("record the result of a recovered deployment", "id", dep.ID, "err", err)
		return
	}
	level := "info"
	if status != store.StatusSucceeded {
		level = "error"
	}
	e.event(dep.ID, level, "deployment %s", status)
	if done, err := e.st.GetDeployment(ctx, dep.ID); err == nil {
		e.emitFinished(done)
	}
	e.announce(dep.ID)
}

// sweep asks every activator that can to remove what a crashed deployment left behind, for every instance.
func (e *Engine) sweep(ctx context.Context) error {
	groups, err := e.groups(ctx)
	if err != nil {
		return err
	}
	for _, g := range groups {
		for _, in := range g.instances {
			a, err := e.activator(in)
			if err != nil {
				continue
			}
			if s, ok := a.(Sweeper); ok {
				if err := s.Sweep(ctx, in); err != nil {
					return fmt.Errorf("sweep %s: %w", in.Ref, err)
				}
			}
		}
	}
	return nil
}

// resume gives their turn back to the deployments that waited for it when the agent stopped, oldest first.
func (e *Engine) resume(ctx context.Context) error {
	pending, err := e.st.Pending(ctx)
	if err != nil {
		return err
	}
	for _, dep := range pending {
		if dep.WaitingFor == store.WaitApproval {
			continue
		}
		in, err := e.instance(ctx, dep.Ref)
		if err != nil {
			e.finishCancelled(dep.ID, fmt.Sprintf("%s is not configured any more", dep.Ref))
			continue
		}
		e.ensureWaiter(dep.ID)
		if err := e.enqueue(in, dep.ID); err != nil {
			e.finishCancelled(dep.ID, err.Error())
		}
	}
	return nil
}

// StartService, StopService and RestartService start, stop and restart what runs a service. A service the file stops
// (enabled: false) is refused: it would be stopped again at the next enforcement. They take the turn of the service, so
// that they never move containers a deployment is moving, and they are not undone by the caller's context ending half way.
func (e *Engine) StartService(ctx context.Context, ref model.Ref) error {
	return e.control(ctx, ref, "start", Controller.Start)
}

func (e *Engine) StopService(ctx context.Context, ref model.Ref) error {
	return e.control(ctx, ref, "stop", Controller.Stop)
}

func (e *Engine) RestartService(ctx context.Context, ref model.Ref) error {
	return e.control(ctx, ref, "restart", Controller.Restart)
}

func (e *Engine) control(ctx context.Context, ref model.Ref, what string, act func(Controller, context.Context, Instance) error) error {
	in, err := e.instance(ctx, ref)
	if err != nil {
		return err
	}
	if in.BuildOnly {
		return buildOnly(in, map[string]string{"start": "started", "stop": "stopped", "restart": "restarted"}[what])
	}
	a, err := e.activator(in)
	if err != nil {
		return err
	}
	ctl, ok := a.(Controller)
	if !ok {
		return ErrNotControllable
	}
	if what != "stop" && !in.Enabled() {
		return &StoppedError{Ref: ref}
	}
	release, ok := e.hold(ref, what)
	if !ok {
		return ErrBusy
	}
	defer release()
	grace := restartGrace
	if c := in.Container(); c != nil {
		grace += c.Run.Stop()
		if n := c.Copies(); n > 1 && what == "restart" { // group after group, each fit to serve before the next
			h := c.Run.HealthSpec()
			grace += time.Duration((n+rollingShare(n)-1)/rollingShare(n)) * (c.Run.Stop() + h.Wait() + h.Stable())
		}
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), grace)
	defer cancel()
	e.log.Info("service "+what, "service", ref.String())
	if err := act(ctl, ctx, in); err != nil {
		return err
	}
	// Docker may give a restarted container another host port: the proxy is pointed at the one it has now at once, the
	// periodic reconcile being the safety net, so a failure here is only logged.
	if err := e.Reconcile(ctx); err != nil {
		e.log.Warn("could not reconcile the proxy after a service was controlled", "service", ref.String(), "err", err)
	}
	return nil
}

// ensureWaiter makes sure Await can wait for a deployment that was asked before the agent restarted: the engine keeps a
// channel for every deployment that has not ended, and one that was recorded by an earlier run has none.
func (e *Engine) ensureWaiter(id string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.waiters[id] == nil {
		e.waiters[id] = make(chan struct{})
	}
}
