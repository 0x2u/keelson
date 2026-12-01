package deploy

import (
	"context"
	"errors"
	"fmt"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// recordActivator deploys the kinds whose deployment only records that a definition is in force: nothing is started and
// nothing is served. A job is run by the scheduler, which main reloads when the configuration changes, and a database is
// created by its own manager; the deployment gives them a version in the history, a record of when the definition took
// effect, and the migrations of the recipe where a kind has any.
type recordActivator struct {
	e    *Engine
	kind string
	// prepare runs before the definition is recorded: what the kind must have in place first.
	prepare func(ctx context.Context, in Instance) error
}

func newJobActivator(e *Engine) *recordActivator { return &recordActivator{e: e, kind: "job"} }

func (a *recordActivator) Kind() string { return a.kind }

// Resolve names the version: the one asked for (a rollback, a retry) or a new id, from the commit when there is one.
// Nothing is built, so a commit is only the name.
func (a *recordActivator) Resolve(ctx context.Context, in Instance, req Request) (Resolution, error) {
	if req.Version != "" || req.Tag != "" || req.Digest != "" {
		if req.Version == "" || req.Tag != "" || req.Digest != "" || req.SHA != "" {
			return Resolution{}, fmt.Errorf("%w: a %s service takes a version or a commit", ErrInvalidTarget, a.kind)
		}
		if !versionIDPattern.MatchString(req.Version) {
			return Resolution{}, fmt.Errorf("%w: %q is not a version id", ErrInvalidTarget, req.Version)
		}
		return Resolution{Version: req.Version, Local: true}, nil
	}
	if req.SHA != "" && len(req.SHA) < 7 {
		return Resolution{}, fmt.Errorf("%w: %q is not a commit hash", ErrInvalidTarget, req.SHA)
	}
	return Resolution{Version: newVersionID(a.e.now(), req.SHA), Local: true}, nil
}

func (a *recordActivator) Fetch(context.Context, *Run) error { return nil }

func (a *recordActivator) StepContext(*Run) StepContext { return StepContext{} }

// Activate records the version as the one in force.
func (a *recordActivator) Activate(ctx context.Context, r *Run) (Undo, error) {
	if a.prepare != nil {
		if err := a.prepare(ctx, r.Instance); err != nil {
			return nil, err
		}
	}
	old, err := a.e.st.GetServiceState(ctx, r.Ref)
	if err != nil && !isNotFound(err) {
		return nil, err
	}
	if err := a.e.st.SetServiceState(ctx, store.ServiceState{Ref: r.Ref, Kind: a.kind, Version: r.Version}, a.e.now()); err != nil {
		return nil, fmt.Errorf("record the version: %w", err)
	}
	return &recordUndo{a: a, ref: r.Ref, old: old, had: err == nil}, nil
}

type recordUndo struct {
	a   *recordActivator
	ref model.Ref
	old store.ServiceState
	had bool
}

// Revert puts the previous record back; with none there is nothing in force again.
func (u *recordUndo) Revert(ctx context.Context, cause error) (string, error) {
	if !u.had {
		if err := u.a.e.st.DeleteServiceState(ctx, u.ref); err != nil {
			return store.StatusFailed, fmt.Errorf("%v; forget the version: %w", cause, err)
		}
		return store.StatusFailed, cause
	}
	if err := u.a.e.st.SetServiceState(ctx, u.old, u.a.e.now()); err != nil {
		return store.StatusRollbackFailed, fmt.Errorf("%v; rollback failed: %w", cause, err)
	}
	return store.StatusRolledBack, cause
}

func (u *recordUndo) Commit(context.Context) error { return nil }

func (a *recordActivator) Verify(context.Context, *Run) (bool, error) { return false, nil }

func (a *recordActivator) Serving(ctx context.Context, in Instance) (Serving, error) {
	st, err := a.e.st.GetServiceState(ctx, in.Ref)
	if isNotFound(err) {
		return Serving{}, nil
	}
	if err != nil {
		return Serving{}, err
	}
	return Serving{Version: st.Version, Present: true, Running: true}, nil
}

// Previous is the first version that was in force before and is not the current one: a definition has no files to lose.
func (a *recordActivator) Previous(_ context.Context, _ Instance, candidates []string) (string, error) {
	if len(candidates) == 0 {
		return "", nil
	}
	return candidates[0], nil
}

// Promote carries the version in force in from to the other environment.
func (a *recordActivator) Promote(ctx context.Context, from, _ Instance) (Resolution, error) {
	sv, err := a.Serving(ctx, from)
	if err != nil {
		return Resolution{}, err
	}
	if !sv.Present {
		return Resolution{}, fmt.Errorf("%w: nothing is deployed in %s", ErrNoVersion, from.Ref)
	}
	return Resolution{Version: sv.Version, Local: true}, nil
}

// Recover: the record is a single row written at the end of the activation, so it says whether the version took effect.
func (a *recordActivator) Recover(ctx context.Context, d store.Deployment, in Instance) (string, error) {
	st, err := a.e.st.GetServiceState(ctx, in.Ref)
	if err != nil && !isNotFound(err) {
		return "", err
	}
	if err == nil && st.Version == d.Version {
		return store.StatusSucceeded, nil
	}
	return store.StatusFailed, errors.New("interrupted: agent restarted")
}

// Remove forgets the record.
func (a *recordActivator) Remove(ctx context.Context, in Instance) error {
	return a.e.st.DeleteServiceState(ctx, in.Ref)
}

// Start, Stop and Restart: a job runs on its schedule and a database is managed by its own manager, so there is nothing
// to start or stop; they are refused with ErrNotControllable.
func (a *recordActivator) Start(context.Context, Instance) error   { return ErrNotControllable }
func (a *recordActivator) Stop(context.Context, Instance) error    { return ErrNotControllable }
func (a *recordActivator) Restart(context.Context, Instance) error { return ErrNotControllable }
