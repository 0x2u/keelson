package deploy

import (
	"context"
	"fmt"
	"slices"
	"sort"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// stopGrace is what a stop is given beyond the container's own stop timeout: the engine's reply after the kill.
const stopGrace = 10 * time.Second

// EnforceStopped keeps every service the file stops (enabled: false) stopped: what is running of it is stopped, never
// removed (starting it again is a start), and its routes answer 503 (see buildDesired). It runs at every tick of the
// reconciler and after a change of the files, so that whatever starts such a service (a person, a restart policy after a
// boot, a recovery after a crash of the agent) is undone within seconds. A service being deployed or acted on is left
// alone and looked at again next time. A service already stopped costs one listing.
func (e *Engine) EnforceStopped(ctx context.Context) error {
	groups, err := e.groups(ctx)
	if err != nil {
		return err
	}
	var stopped []Instance
	for _, g := range groups {
		for _, in := range g.instances {
			if !in.Enabled() {
				stopped = append(stopped, in)
			}
		}
	}
	sort.Slice(stopped, func(i, j int) bool { return stopped[i].Ref.String() < stopped[j].Ref.String() })
	var first error
	for _, in := range stopped {
		if err := e.enforceStopped(ctx, in); err != nil && first == nil {
			first = fmt.Errorf("%s: %w", in.Ref, err)
		}
	}
	return first
}

func (e *Engine) enforceStopped(ctx context.Context, in Instance) error {
	a, err := e.activator(in)
	if err != nil {
		return nil // a kind this agent cannot run has nothing of it to stop
	}
	enf, ok := a.(Enforcer)
	if !ok {
		return nil
	}
	release, ok := e.hold(in.Ref, "enforce")
	if !ok {
		return nil // a deployment or an operation is under way: not fought with
	}
	defer release()
	// The files may have changed while the turn was taken: look again at what is in force.
	now, err := e.instance(ctx, in.Ref)
	if err != nil || now.Enabled() {
		return nil
	}
	return enf.EnforceStopped(ctx, now)
}

// EnforceStopped stops the containers of the service that run, with the service's stop_timeout, and removes none: the
// containers keep their place for the day the file starts the service again. A container adopted in place has no labels:
// it is the one the state names.
func (c *containerActivator) EnforceStopped(ctx context.Context, in Instance) error {
	list, err := c.e.eng.ListByLabel(ctx, model.LabelProject+"="+in.Ref.Project)
	if err != nil {
		return err
	}
	var names []string
	for _, ct := range list {
		if ct.Labels[model.LabelService] != in.Ref.Service || ct.Labels[model.LabelEnv] != in.Ref.Env ||
			ct.Labels[model.LabelRole] == model.RoleStep {
			continue
		}
		if ct.State != "running" && ct.State != "restarting" {
			continue
		}
		names = append(names, ct.Name)
	}
	st, err := c.e.st.GetServiceState(ctx, in.Ref)
	if err != nil && !isNotFound(err) {
		return err
	}
	if err == nil && st.Container != "" && !slices.Contains(names, st.Container) { // an adopted one has no replicas
		det, err := c.e.eng.Inspect(ctx, st.Container)
		if err != nil && !docker.IsNotFound(err) {
			return err
		}
		if err == nil && det.Labels[model.LabelManaged] == "" && (det.State.Running || det.State.Restarting) {
			names = append(names, st.Container)
		}
	}
	stop := in.Container().Run.Stop()
	for _, name := range names {
		c.e.log.Warn("stopping a container of a service that is stopped (enabled: false)", "service", in.Ref.String(), "container", name)
		// The stop is not cut short with the caller's context: a half-stopped container is worse than a late one.
		sctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), stop+stopGrace)
		err := c.e.eng.Stop(sctx, name, int(stop.Seconds()))
		cancel()
		if err != nil && !docker.IsNotFound(err) {
			return fmt.Errorf("stop %s: %w", name, err)
		}
	}
	return nil
}

// Reload puts a new configuration in force. What it stops (enabled: false) is stopped, and the proxy is told, in the
// background: a stop may take a whole stop_timeout, and the one who applies the change must not wait for it (the
// reconciler would do the same at its next tick).
func (e *Engine) Reload(cfg *model.Config) {
	e.cfg.Store(cfg)
	go func() {
		ctx := e.base
		if err := e.EnforceStopped(ctx); err != nil && ctx.Err() == nil {
			e.log.Warn("could not stop the services that the files stop", "err", err)
		}
		if err := e.Reconcile(ctx); err != nil && ctx.Err() == nil {
			e.log.Warn("could not reconcile the proxy after a change of the files", "err", err)
		}
	}()
}
