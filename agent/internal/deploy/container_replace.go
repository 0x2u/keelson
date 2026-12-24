package deploy

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// prevSuffix names the container of the previous version of a service replaced in place (stop_first): it is kept
// stopped, under this name, until the new version has proved itself.
const prevSuffix = ".prev"

// activateReplace deploys a service that never runs two instances (order stop_first): the serving container is stopped
// and renamed to <Base>.prev, the new one starts under the service's own name, and the previous one is only removed
// once the deployment is final. A failure puts the previous container back. (The order start_first runs the new one
// beside the old one: it is activateSwitch.)
func (c *containerActivator) activateReplace(ctx context.Context, r *Run) (Undo, error) {
	e := c.e
	run := r.Container().Run
	name := r.Ref.Base()
	prev := name + prevSuffix

	// Everything that can fail without touching the serving container comes first.
	port := 0
	if hp := hostPortsOf(run); len(hp) > 0 {
		port = hp[0] // the old container is stopped before the new one starts: the same port is free
	}
	spec, err := c.containerSpec(r, name, port)
	if err != nil {
		return nil, err
	}
	old, hadOld, err := c.servingState(ctx, r)
	if err != nil {
		return nil, err
	}

	hctx, cancel := context.WithTimeout(ctx, healthBudget(run))
	defer cancel()

	if _, err := e.eng.Inspect(hctx, prev); err == nil {
		r.Log.Warn("removing stale container %s", prev)
		if err := e.discard(hctx, r.Ref, prev); err != nil && !docker.IsNotFound(err) {
			return nil, fmt.Errorf("remove stale %s: %w", prev, err)
		}
	} else if !docker.IsNotFound(err) {
		return nil, err
	}
	if hadOld {
		// A state that names a container that is gone leaves nothing to stop and nothing to put back.
		if _, err := e.eng.Inspect(hctx, old.Container); docker.IsNotFound(err) {
			hadOld = false
		} else if err != nil {
			return nil, err
		}
	}

	r.beginRollout(model.OrderStopFirst, old, hadOld, name, port)
	u := &replaceUndo{c: c, r: r, name: name, prev: prev, old: old, hadOld: hadOld}
	if hadOld {
		// The serving container goes away from here until the new one is up or the old one is back.
		e.BeginSwap(r.Ref)
		r.Log.Info("stopping %s (running %s)", old.Container, old.Version)
		if err := e.eng.Stop(hctx, old.Container, int(run.Stop().Seconds())); err != nil {
			e.EndSwap(r.Ref)
			return nil, fmt.Errorf("stop %s: %w", old.Container, err)
		}
		if err := e.eng.Rename(hctx, old.Container, prev); err != nil {
			defer e.EndSwap(r.Ref)
			if serr := e.eng.Start(hctx, old.Container); serr != nil {
				return nil, failure(store.StatusRollbackFailed, "rename %s: %v; restart: %v", old.Container, err, serr)
			}
			return nil, fmt.Errorf("rename %s: %w", old.Container, err)
		}
		// From here until the new container serves, nothing does: the gap a stop-first replacement accepts.
		r.slotTo(r.Detail.Rollout.Previous, apitypes.SlotStopped)
		r.rolloutMoved(apitypes.RolloutPrevStopped, 0, "")
		r.trafficTo(apitypes.TrafficNone, 0)
		r.rolloutMoved(apitypes.RolloutTrafficNone, 0, "")
	}

	t, err := c.startNew(hctx, r, spec, port)
	if err == nil && t.hostPort == 0 && r.Routed() {
		err = fmt.Errorf("container port %d is not published on the host", containerPortOf(run))
	}
	if err == nil {
		// The proxy and the state move together; without a route this only records the state.
		if err = e.switchTraffic(hctx, c.stateOf(r, name, t.hostPort)); err != nil {
			err = fmt.Errorf("switch traffic: %w", err)
		}
	}
	if err != nil {
		status, rerr := u.revert(ctx, err, true)
		if status == store.StatusFailed {
			return nil, rerr // the previous version was never touched, or there was none: a plain failure
		}
		return nil, &Failure{Status: status, Err: rerr}
	}
	r.live = t
	r.Detail.Container, r.Detail.HostPort = name, t.hostPort
	r.trafficTo(apitypes.TrafficNew, 100)
	r.slotTo(&r.Detail.Rollout.New, apitypes.SlotServing)
	r.rolloutMoved(apitypes.RolloutTrafficNew, 100, "")
	return u, nil
}

// replaceUndo is a replacement in place that is not final yet: the previous container, stopped, waits under <Base>.prev.
type replaceUndo struct {
	c      *containerActivator
	r      *Run
	name   string
	prev   string
	old    store.ServiceState
	hadOld bool
}

// Revert is the way back after a failure once the new container serves (a step after the activation failed).
func (u *replaceUndo) Revert(ctx context.Context, cause error) (string, error) {
	return u.revert(ctx, cause, false)
}

// revert removes the new container (its last output kept as events) and puts the previous one back. When it cannot, the
// deployment ends rollback_failed. Without a previous container, a failure before the traffic moved leaves nothing
// running (failed); one after leaves the new container, which is reported as failed too.
func (u *replaceUndo) revert(ctx context.Context, cause error, beforeServing bool) (string, error) {
	e, r := u.c.e, u.r
	defer func() {
		if u.hadOld {
			e.EndSwap(r.Ref)
		}
	}()
	cctx, cancel := cleanupContext(ctx)
	defer cancel()
	r.Log.Error("the new container failed: %v", cause)
	r.newFailed(cause)
	e.recordOutput(r.ID, u.name) // before the container goes: its output is the cause
	if !u.hadOld {
		if beforeServing {
			if u.c.removeContainer(cctx, r.Ref, r.Log, u.name, int(r.Container().Run.Stop().Seconds())) {
				r.rolloutMoved(apitypes.RolloutNewRemoved, 0, "")
			}
			return store.StatusFailed, cause
		}
		r.Log.Warn("nothing was serving before this version, so there is no previous version to go back to: %s stays", u.name)
		return store.StatusFailed, fmt.Errorf("the new version failed and nothing was serving before it: %w", cause)
	}
	if err := e.discard(cctx, r.Ref, u.name); err != nil && !docker.IsNotFound(err) {
		r.Log.Warn("could not remove failed container %s: %v", u.name, err)
	} else {
		r.rolloutMoved(apitypes.RolloutNewRemoved, 0, "")
	}
	r.Log.Info("restoring previous container (%s)", u.old.Version)
	rctx, cancelRestore := restoreContext(ctx, r.Container().Run)
	defer cancelRestore()
	if err := u.c.restorePrevious(rctx, r.Ref, r.Container().Run, r.Log, restoredName(r.Ref, u.old)); err != nil {
		e.recordOutput(r.ID, u.name) // the restored container stays: its output tells why it did not come back
		r.slotTo(r.Detail.Rollout.Previous, apitypes.SlotFailed)
		r.rolloutMoved(apitypes.RolloutBackFailed, 0, err.Error())
		return store.StatusRollbackFailed, fmt.Errorf("%v; rollback failed: %w", cause, err)
	}
	r.Log.Info("previous version restored and healthy")
	r.trafficBack()
	return store.StatusRolledBack, cause
}

// Commit removes the previous container and the images beyond keep_images.
func (u *replaceUndo) Commit(ctx context.Context) error {
	e, r := u.c.e, u.r
	if u.hadOld {
		defer e.EndSwap(r.Ref)
	}
	var err error
	if u.hadOld {
		if rerr := e.discard(ctx, r.Ref, u.prev); rerr != nil && !docker.IsNotFound(rerr) {
			err = fmt.Errorf("remove %s: %w", u.prev, rerr)
		}
	}
	u.c.pruneImages(ctx, r)
	return err
}

// restorePrevious puts the stopped <Base>.prev container back in service under name (restoredName), waits for it to be
// healthy, and makes the state of the service say where it is again (the container may have been named otherwise, and
// the engine gives a restarted container another random port).
func (c *containerActivator) restorePrevious(ctx context.Context, ref model.Ref, run *model.Run, log Log, name string) error {
	e := c.e
	prev := ref.Base() + prevSuffix
	if err := e.eng.Rename(ctx, prev, name); err != nil {
		return fmt.Errorf("rename %s: %w", prev, err)
	}
	if err := e.eng.Start(ctx, name); err != nil {
		return fmt.Errorf("start restored container: %w", err)
	}
	if err := e.waitStable(ctx, run.HealthSpec(), name, func(string) {}); err != nil {
		return err
	}
	return c.fixState(ctx, ref, run, name)
}

// restoredName is the name a previous container comes back under: the service's own, except for a container adopted in
// place, which keeps the one it had (other containers may reach it by that name).
func restoredName(ref model.Ref, old store.ServiceState) string {
	var d stateDetail
	if old.Container != "" && json.Unmarshal(old.Detail, &d) == nil && d.Adopted {
		return old.Container
	}
	return ref.Base()
}

// fixState makes the state of the service name the container that serves it and the port it listens on now. A service
// without a state (never deployed by the agent) keeps having none.
func (c *containerActivator) fixState(ctx context.Context, ref model.Ref, run *model.Run, name string) error {
	e := c.e
	st, err := e.st.GetServiceState(ctx, ref)
	if err != nil {
		if isNotFound(err) {
			return nil
		}
		return err
	}
	port := st.HostPort
	if len(hostPortsOf(run)) == 0 && containerPortOf(run) > 0 {
		det, err := e.eng.Inspect(ctx, name)
		if err != nil {
			return err
		}
		port = hostPortIn(det, containerPortOf(run))
	}
	if st.Container == name && st.HostPort == port {
		return nil
	}
	st.Container, st.HostPort = name, port
	return e.switchTraffic(ctx, st)
}
