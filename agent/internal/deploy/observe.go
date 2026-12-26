package deploy

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/store"
)

// States a service of an environment is in, computed from its last deployment and from what really serves.
const (
	// StateLive: it serves, and nothing says it should not.
	StateLive = "live"
	// StateDown: it should serve and does not (its container is gone, stopped, or restarting).
	StateDown = "down"
	// StateDegraded: it serves, but its health check says it is unhealthy, or some of its replicas do not.
	StateDegraded = "degraded"
	// StateStopped: the file stops it (enabled: false).
	StateStopped = "stopped"
	// StateBlocked: its last deployment could not start for want of something (a connection, a secret).
	StateBlocked = "blocked"
	// StateStale: it serves, but the secrets or connections it was deployed with changed since: it needs a redeployment.
	StateStale = "stale"
	// StateUnknown: nothing says (never deployed, or what serves cannot be read).
	StateUnknown = "unknown"
)

// ServiceStatus is the computed state of one service of one environment, and why.
type ServiceStatus struct {
	Ref   model.Ref `json:"service"`
	Kind  string    `json:"kind"`
	State string    `json:"state"`
	// Reason says in a sentence why the state is not live; empty for a live service.
	Reason string `json:"reason,omitempty"`
	// Version is what serves, "" when nothing known does.
	Version string `json:"version,omitempty"`
	// Replicas are the containers of a service that has several, nil for one that has one.
	Replicas []Replica `json:"replicas,omitempty"`
	// Stale is true when the inputs of the service changed since its last successful deployment, whatever its state.
	Stale bool `json:"stale"`
	// Deploying says a deployment or another operation holds the service right now.
	Deploying bool `json:"deploying"`
	// LastDeployment is the most recent deployment of the service, nil when it has none.
	LastDeployment *store.Deployment `json:"last_deployment,omitempty"`
}

// allInstances lists every service of every environment that runs on this server: the declared ones and the generated
// ones, ordered by reference.
func (e *Engine) allInstances(ctx context.Context) ([]Instance, error) {
	groups, err := e.groups(ctx)
	if err != nil {
		return nil, err
	}
	var out []Instance
	for _, g := range groups {
		for _, in := range g.instances {
			out = append(out, in)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Ref.String() < out[j].Ref.String() })
	return out, nil
}

// Status computes the state of every service of this server. A service whose state cannot be read is unknown with the
// reason, and does not fail the others.
func (e *Engine) Status(ctx context.Context) ([]ServiceStatus, error) {
	list, err := e.allInstances(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]ServiceStatus, 0, len(list))
	for _, in := range list {
		out = append(out, e.statusOf(ctx, in))
	}
	return out, nil
}

// StatusOf computes the state of one service.
func (e *Engine) StatusOf(ctx context.Context, ref model.Ref) (ServiceStatus, error) {
	in, err := e.instance(ctx, ref)
	if err != nil {
		return ServiceStatus{}, err
	}
	return e.statusOf(ctx, in), nil
}

// notCreatedHere is a database the agent only knows of: an external server, a SQLite file, a volume. There is nothing to
// deploy, so one that never was is as it should be.
func notCreatedHere(in Instance) bool {
	db, ok := in.Service.Spec.(*model.Database)
	return ok && !db.Managed
}

func (e *Engine) statusOf(ctx context.Context, in Instance) ServiceStatus {
	st := ServiceStatus{Ref: in.Ref, Kind: in.Service.Kind, State: StateUnknown, Deploying: e.busyRef(in.Ref)}
	unknown := func(format string, args ...any) ServiceStatus {
		st.State, st.Reason = StateUnknown, fmt.Sprintf(format, args...)
		return st
	}

	page, err := e.st.ListDeployments(ctx, store.DeploymentFilter{Project: in.Ref.Project, Service: in.Ref.Service, Env: in.Ref.Env}, "", 1)
	if err != nil {
		return unknown("the deployments cannot be read: %v", err)
	}
	if len(page.Items) > 0 {
		st.LastDeployment = &page.Items[0]
	}
	if !in.Enabled() {
		st.State, st.Reason = StateStopped, "the file stops it (enabled: false)"
		return st
	}
	if st.Stale, err = e.stale(ctx, in); err != nil {
		return unknown("the inputs cannot be read: %v", err)
	}
	if last := st.LastDeployment; last != nil && last.Status == store.StatusBlocked {
		st.State, st.Reason = StateBlocked, last.Error
		return st
	}
	a, err := e.activator(in)
	if err != nil {
		return unknown("%v", err)
	}
	sv, err := a.Serving(ctx, in)
	if err != nil {
		return unknown("what serves cannot be read: %v", err)
	}
	st.Version, st.Replicas = sv.Version, sv.Replicas
	switch {
	case !sv.Present && st.LastDeployment == nil && notCreatedHere(in):
		st.State = StateLive
	case !sv.Present && st.LastDeployment == nil:
		return unknown("never deployed")
	case !sv.Present:
		past, err := e.st.Succeeded(ctx, in.Ref, 1)
		switch s := st.LastDeployment.Status; {
		case err != nil:
			return unknown("the deployments cannot be read: %v", err)
		case len(past) > 0:
			st.State, st.Reason = StateDown, "nothing serves it: its container is gone"
		case s == store.StatusPending || s == store.StatusRunning:
			return unknown("its first deployment is under way")
		default:
			st.State, st.Reason = StateDown, "nothing serves it: no deployment succeeded yet"
		}
	case sv.Restarting:
		st.State, st.Reason = StateDown, "it keeps restarting"
	case !sv.Running:
		st.State, st.Reason = StateDown, fmt.Sprintf("it is not running (exit code %d)", sv.ExitCode)
	case sv.Health == "unhealthy":
		st.State, st.Reason = StateDegraded, "its health check fails"
	case sv.Short() != "":
		st.State, st.Reason = StateDegraded, sv.Short()
	case st.Stale:
		st.State, st.Reason = StateStale, "its secrets or connections changed since its last deployment"
	default:
		st.State = StateLive
	}
	return st
}

// stale tells whether the secrets and connections of the service differ from those its last successful deployment was
// given. A service that was never deployed, or deployed before inputs were recorded, is not stale; nor is a job, whose
// every run reads them again.
func (e *Engine) stale(ctx context.Context, in Instance) (bool, error) {
	if _, ok := in.Service.Spec.(*model.Job); ok {
		return false, nil
	}
	past, err := e.st.Succeeded(ctx, in.Ref, 1)
	if err != nil || len(past) == 0 {
		return false, err
	}
	var d Detail
	if err := json.Unmarshal(past[0].Detail, &d); err != nil || d.Inputs == "" {
		return false, nil
	}
	now, err := e.resolveInputs(in, false)
	if err != nil {
		return false, err
	}
	return now.Hash != d.Inputs, nil
}

// Observe reports the state of every container service for the availability watcher. A service the file stops says so
// and nothing else (its container is meant to be down); one a deployment holds is busy.
func (e *Engine) Observe(ctx context.Context) ([]notify.ServiceState, error) {
	list, err := e.allInstances(ctx)
	if err != nil {
		return nil, err
	}
	var out []notify.ServiceState
	for _, in := range list {
		if in.Container() == nil {
			continue
		}
		s := notify.ServiceState{Ref: in.Ref, Busy: e.busyRef(in.Ref)}
		if !in.Enabled() {
			s.Stopped = true
			out = append(out, s)
			continue
		}
		a, err := e.activator(in)
		if err != nil {
			return nil, err
		}
		sv, err := a.Serving(ctx, in)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", in.Ref, err)
		}
		s.Present, s.Running, s.Restarting, s.Health, s.ExitCode, s.Short = sv.Present, sv.Running, sv.Restarting, sv.Health, sv.ExitCode, sv.Short()
		out = append(out, s)
	}
	return out, nil
}
