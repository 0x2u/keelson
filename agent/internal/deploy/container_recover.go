package deploy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// Recover resolves a deployment of a container service found running at startup, by what really serves.
//
// A service replaced in place has its previous container under <Base>.prev while the swap is open. If the state already
// names the new version in the container of the service, the swap happened and the new version serves: the previous
// container is only removed. Otherwise the swap was cut short: the new container goes, the previous one comes back.
//
// A blue/green deployment switched when the state names its container; then the new version serves. Otherwise nothing was
// switched, the previous version kept serving, and the containers of the deployment are orphans to remove.
func (c *containerActivator) Recover(ctx context.Context, d store.Deployment, in Instance) (string, error) {
	e := c.e
	log := Log{e: e, id: d.ID}
	run := in.Container().Run
	name := in.Ref.Base()
	prev := name + prevSuffix

	st, err := e.st.GetServiceState(ctx, in.Ref)
	hasState := err == nil
	if err != nil && !isNotFound(err) {
		return "", err
	}

	if kept, err := e.eng.Inspect(ctx, prev); err == nil {
		if hasState && st.Version == d.Version && st.Container == name {
			if _, ok := e.containerRunning(ctx, name); ok {
				log.Warn("interrupted by an agent restart after the new version took over: it is serving")
				c.removeContainer(ctx, in.Ref, log, prev, int(run.Stop().Seconds()))
				return store.StatusSucceeded, nil
			}
		}
		log.Warn("interrupted by an agent restart during the swap; restoring the previous version")
		if err := e.discard(ctx, in.Ref, name); err != nil && !docker.IsNotFound(err) {
			return store.StatusRollbackFailed, fmt.Errorf("interrupted: remove the new container: %w", err)
		}
		// The state still names the previous container until the new one took over: one adopted in place goes back
		// under its own name. When it names the new version already, the container kept says which one it goes back to.
		old := st
		if !hasState || st.Version == d.Version && kept.Image != st.Version {
			old = store.ServiceState{Ref: in.Ref, Kind: "container", Version: kept.Image, Container: name, HostPort: envPort(kept.Env, run.PortEnvName())}
		}
		rctx, cancel := restoreContext(ctx, run)
		defer cancel()
		if err := c.restorePrevious(rctx, run, old); err != nil {
			return store.StatusRollbackFailed, fmt.Errorf("interrupted: restore the previous version: %w", err)
		}
		c.startOthers(rctx, log, old)
		return store.StatusRolledBack, errors.New("interrupted: agent restarted during the swap")
	} else if !docker.IsNotFound(err) {
		return "", err
	}

	if hasState && st.Version == d.Version && st.Container == name+"-"+d.ID {
		log.Warn("interrupted by an agent restart after traffic was switched; the new version is serving")
		return store.StatusSucceeded, nil
	}
	log.Warn("interrupted by an agent restart before anything was switched; the previous version, if any, kept serving")
	// The new container of a deployment cut short is no use to anybody: it goes, whatever its name.
	list, err := e.eng.ListByLabel(ctx, model.LabelDeployment+"="+d.ID)
	if err != nil {
		return "", err
	}
	for _, ct := range list {
		if hasState && st.Runs(ct.Name) {
			continue
		}
		c.removeContainer(ctx, in.Ref, log, ct.Name, int(run.Stop().Seconds()))
	}
	return store.StatusFailed, errors.New("interrupted: agent restarted")
}

// instanceContainers lists the containers the agent made for the service of in, whatever their names: the labels are the
// identity.
func (c *containerActivator) instanceContainers(ctx context.Context, in Instance) ([]docker.Container, error) {
	list, err := c.e.eng.ListByLabel(ctx, model.LabelProject+"="+in.Ref.Project)
	if err != nil {
		return nil, err
	}
	var out []docker.Container
	for _, ct := range list {
		if ct.Labels[model.LabelService] == in.Ref.Service && ct.Labels[model.LabelEnv] == in.Ref.Env {
			out = append(out, ct)
		}
	}
	return out, nil
}

// Sweep removes what a crashed deployment left behind: the throwaway containers of its steps and the containers of
// versions that do not serve. It is run when nothing of the service runs (at startup).
//
// If the state of the service cannot be trusted to name the container that serves (it names one that does not exist, or
// it has no row while nothing was ever deployed from this database: a database restored from an older copy while the
// site still runs), the newest running container is adopted as the serving one and running containers are left alone:
// a later deployment, which then has a state, removes them.
func (c *containerActivator) Sweep(ctx context.Context, in Instance) error {
	e := c.e
	list, err := c.instanceContainers(ctx, in)
	if err != nil {
		return err
	}
	var versions []docker.Container
	for _, ct := range list {
		if ct.Labels[model.LabelRole] == model.RoleStep {
			e.log.Warn("removing the container of an interrupted step", "service", in.Ref.String(), "container", ct.Name)
			if err := e.eng.RemoveThrowaway(ctx, ct.ID); err != nil && !docker.IsNotFound(err) {
				return err
			}
			continue
		}
		versions = append(versions, ct)
	}

	st, err := e.st.GetServiceState(ctx, in.Ref)
	hasState := err == nil
	if err != nil && !isNotFound(err) {
		return err
	}
	lost, err := c.stateLost(ctx, in, hasState, st, versions)
	if err != nil {
		return err
	}
	if lost {
		adopted, ok, err := c.adoptServing(ctx, in, versions)
		if err != nil {
			return err
		}
		if ok {
			st = adopted
		}
	}
	for _, ct := range versions {
		if st.Runs(ct.Name) {
			continue
		}
		if lost && ct.State == "running" {
			e.log.Warn("the state of a service was lost: leaving a running container alone", "service", in.Ref.String(), "container", ct.Name, "adopted", strings.Join(containerNames(st), ", "))
			continue
		}
		e.log.Warn("removing an orphaned container", "service", in.Ref.String(), "container", ct.Name)
		if err := e.discard(ctx, in.Ref, ct.Name); err != nil && !docker.IsNotFound(err) {
			return err
		}
	}
	return nil
}

// stateLost says whether the state cannot be trusted to name the serving container. A state that names a container that
// exists is trusted, labelled or not (a container adopted in place has no labels): a leftover labelled container never
// takes its place.
func (c *containerActivator) stateLost(ctx context.Context, in Instance, hasState bool, st store.ServiceState, versions []docker.Container) (bool, error) {
	if hasState {
		for _, ct := range versions {
			if st.Runs(ct.Name) {
				return false, nil
			}
		}
		if len(versions) == 0 {
			return false, nil
		}
		if _, err := c.e.eng.Inspect(ctx, st.Container); err == nil {
			return false, nil
		} else if !docker.IsNotFound(err) {
			return false, err
		}
		return true, nil
	}
	if len(versions) == 0 {
		return false, nil
	}
	past, err := c.e.st.ListDeployments(ctx, store.DeploymentFilter{Project: in.Ref.Project, Service: in.Ref.Service, Env: in.Ref.Env}, "", 1)
	if err != nil {
		return false, err
	}
	return len(past.Items) == 0, nil
}

// adoptServing records the newest running container as the one that serves, with the replicas its deployment made with it.
// ok is false when there is none, or its port cannot be read: nothing is then adopted.
func (c *containerActivator) adoptServing(ctx context.Context, in Instance, versions []docker.Container) (st store.ServiceState, ok bool, err error) {
	var newest *docker.Container
	for i := range versions {
		if ct := &versions[i]; ct.State == "running" && (newest == nil || ct.Created > newest.Created) {
			newest = ct
		}
	}
	if newest == nil {
		return st, false, nil
	}
	names := []string{newest.Name}
	if made := newest.Labels[model.LabelDeployment]; made != "" {
		for _, ct := range versions {
			if ct.Name != newest.Name && ct.State == "running" && ct.Labels[model.LabelDeployment] == made {
				names = append(names, ct.Name)
			}
		}
		slices.Sort(names) // the first replica has the shortest name: the others add a number to it
	}
	run := in.Container().Run
	version := ""
	var reps []store.Replica
	for _, name := range names {
		det, err := c.e.eng.Inspect(ctx, name)
		if err != nil {
			return st, false, err
		}
		port := 0
		if len(hostPortsOf(run)) > 0 {
			port = envPort(det.Env, run.PortEnvName())
		} else {
			port = hostPortIn(det, containerPortOf(run))
		}
		if port == 0 && in.Routed() {
			c.e.log.Warn("the state of a service was lost and the port of its running container is unknown: nothing adopted", "service", in.Ref.String(), "container", name)
			return st, false, nil
		}
		version = det.Image
		reps = append(reps, store.Replica{Container: name, HostPort: port})
	}
	raw, _ := json.Marshal(stateDetail{})
	st = store.ServiceState{Ref: in.Ref, Kind: "container", Version: version, Container: reps[0].Container, HostPort: reps[0].HostPort, Others: reps[1:], Detail: raw}
	if err := c.e.st.SetServiceState(ctx, st, c.e.now()); err != nil {
		return store.ServiceState{}, false, err
	}
	c.e.log.Warn("the state of a service was lost: adopted its running container as the serving one", "service", in.Ref.String(), "container", strings.Join(names, ", "), "version", version, "port", st.HostPort)
	return st, true, nil
}

// Remove removes every container of the instance and its state: the instance is going away (a generated environment).
func (c *containerActivator) Remove(ctx context.Context, in Instance) error {
	list, err := c.instanceContainers(ctx, in)
	if err != nil {
		return err
	}
	for _, ct := range list {
		if err := c.e.eng.Stop(ctx, ct.Name, int(in.Container().Run.Stop().Seconds())); err != nil && !docker.IsNotFound(err) {
			return fmt.Errorf("stop %s: %w", ct.Name, err)
		}
		if err := c.e.eng.Remove(ctx, ct.Name); err != nil && !docker.IsNotFound(err) {
			return fmt.Errorf("remove %s: %w", ct.Name, err)
		}
	}
	return c.e.st.DeleteServiceState(ctx, in.Ref)
}

// Start, Stop and Restart act on the containers that serve the service: those its state names, else the one named after
// it. One that cannot be started does not keep the others down.
func (c *containerActivator) Start(ctx context.Context, in Instance) error {
	names, err := c.servingNames(ctx, in)
	if err != nil {
		return err
	}
	return errors.Join(each(names, func(name string) error {
		if err := c.e.eng.Start(ctx, name); err != nil {
			return fmt.Errorf("start %s: %w", name, err)
		}
		return nil
	})...)
}

func (c *containerActivator) Stop(ctx context.Context, in Instance) error {
	names, err := c.servingNames(ctx, in)
	if err != nil {
		return err
	}
	return errors.Join(each(names, func(name string) error {
		if err := c.e.eng.Stop(ctx, name, int(in.Container().Run.Stop().Seconds())); err != nil {
			return fmt.Errorf("stop %s: %w", name, err)
		}
		return nil
	})...)
}

// Restart restarts a service with several replicas without a gap: a few at a time, the others serving meanwhile.
func (c *containerActivator) Restart(ctx context.Context, in Instance) error {
	names, err := c.servingNames(ctx, in)
	if err != nil {
		return err
	}
	if len(names) > 1 {
		return c.restartReplicas(ctx, in, names)
	}
	if err := c.Stop(ctx, in); err != nil {
		return err
	}
	return c.Start(ctx, in)
}

// servingNames are the containers that serve the service.
func (c *containerActivator) servingNames(ctx context.Context, in Instance) ([]string, error) {
	st, err := c.e.st.GetServiceState(ctx, in.Ref)
	switch {
	case err == nil:
		return containerNames(st), nil
	case isNotFound(err):
		return []string{in.Ref.Base()}, nil
	}
	return nil, err
}
