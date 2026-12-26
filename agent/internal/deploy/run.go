package deploy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/steps"
	"github.com/0x2u/keelson/agent/internal/store"
)

// planned is the rail of every deployment, whatever the kind of service: the steps a record plans up front, so that a
// reader sees the whole path. A step a deployment does not go through is skipped, with the reason.
var planned = []string{
	store.StepSource, store.StepBeforeBuild, store.StepBuild, store.StepScan, store.StepBeforeActivate,
	store.StepActivate, store.StepVerify, store.StepAfterActivate, store.StepLive,
}

// recipeOf returns the steps around the build and the activation of a service, nil for a kind that has none.
func recipeOf(in Instance) *model.Recipe {
	switch sp := in.Service.Spec.(type) {
	case *model.Container:
		return &sp.Recipe
	case *model.Static:
		return &sp.Recipe
	case *model.Files:
		return &sp.Recipe
	}
	return nil
}

// execute runs the deployment id, which has its turn, to its final status.
func (e *Engine) execute(id string) {
	bg := context.Background()
	dep, err := e.st.GetDeployment(bg, id)
	if err != nil {
		e.log.Error("read a deployment to run it", "id", id, "err", err)
		e.announce(id)
		return
	}
	if err := e.st.StartDeployment(bg, id, e.now()); err != nil {
		// Cancelled while it waited, or already started: nothing to run.
		e.log.Warn("a deployment cannot start", "id", id, "err", err)
		e.announce(id)
		return
	}
	if err := e.st.PlanSteps(bg, id, planned); err != nil {
		e.log.Error("plan the steps of a deployment", "id", id, "err", err)
	}
	if started, err := e.st.GetDeployment(bg, id); err == nil {
		e.publish(apitypes.EventDeploymentUpdated, started)
	}

	ctx, cancel := context.WithCancel(bg)
	defer cancel()
	e.mu.Lock()
	e.running[id] = cancel
	q, kept := e.requests[id]
	e.mu.Unlock()

	in, err := e.instance(bg, dep.Ref)
	if err != nil {
		e.finishRun(nil, nil, id, dep, store.StatusFailed, fmt.Errorf("%s is not configured any more", dep.Ref))
		return
	}
	a, err := e.activator(in)
	if err != nil {
		e.finishRun(nil, nil, id, dep, store.StatusFailed, err)
		return
	}
	if !kept {
		// The agent restarted while the deployment waited: what was only in memory (the source of a build) is gone, and
		// the version is asked for again as it was recorded.
		q.req = Request{Version: dep.Version}
		if q.res, err = a.Resolve(bg, in, q.req); err != nil {
			e.finishRun(nil, nil, id, dep, store.StatusFailed, err)
			return
		}
	}
	r := &Run{
		ID: id, Instance: in, Request: q.req, Resolution: q.res, Version: dep.Version, Trigger: dep.Trigger,
		Rollback: dep.Trigger == TriggerRollback, Log: Log{e: e, id: id}, e: e, a: a,
	}
	_ = json.Unmarshal(dep.Detail, &r.Detail)

	status, cause := e.drive(ctx, r)
	e.finishRun(r, a, id, dep, status, cause)
}

// drive runs the steps of the deployment and returns the status it ends with and the error that ended it.
func (e *Engine) drive(ctx context.Context, r *Run) (string, error) {
	bg := context.Background()
	in, a := r.Instance, r.a

	if in.BuildOnly {
		// This server builds for another one. It holds none of the runtime inputs of a service it does not run (an
		// environment file, a connection): the build reads its own build variables when it starts. What the builder's
		// operator allows is checked first, before anything is downloaded.
		if err := e.config().Server.BuildCeilings().Check(in.Container().Build); err != nil {
			return store.StatusFailed, fmt.Errorf("refused: %w", err)
		}
	} else {
		if err := e.ensurePreviewDatabases(ctx, r); err != nil {
			return store.StatusFailed, err
		}
		inputs, err := e.resolveInputs(in, true)
		if err != nil {
			var blocked *BlockedError
			if errors.As(err, &blocked) {
				return store.StatusBlocked, err
			}
			return store.StatusFailed, err
		}
		r.Inputs = inputs
		r.Detail.Inputs = inputs.Hash
		r.SaveDetail()
	}

	res := r.Resolution
	rec := recipeOf(in)

	// source: the code of the deployment, in a workspace.
	if res.Build {
		if err := e.stage(r, store.StepSource, func() error { return e.openWorkspace(ctx, r) }); err != nil {
			return store.StatusFailed, err
		}
		defer e.closeWorkspace(r)
	} else {
		e.skip(r, store.StepSource, "nothing to download")
	}

	// before_build
	switch {
	case rec == nil || len(rec.BeforeBuild) == 0:
		e.skip(r, store.StepBeforeBuild, "")
	case r.Rollback || !res.Build:
		e.skip(r, store.StepBeforeBuild, "nothing is built")
	default:
		if err := e.stage(r, store.StepBeforeBuild, func() error { return e.runSteps(ctx, r, rec.BeforeBuild, false, nil) }); err != nil {
			return store.StatusFailed, err
		}
	}

	// build: make the version available here.
	if err := e.stage(r, store.StepBuild, func() error { return a.Fetch(ctx, r) }); err != nil {
		return store.StatusFailed, err
	}

	// The image is built and recorded: a server that only builds is done, and the image leaves for the server that runs it.
	if in.BuildOnly {
		return e.finishBuildOnly(ctx, r), nil
	}

	// scan: an image the service refuses goes no further, before anything runs or changes.
	if err := e.scanGate(ctx, r); err != nil {
		return store.StatusFailed, err
	}

	// before_activate: a backup, a migration. A rollback replays only the steps that ask for it.
	if err := e.aroundActivation(ctx, r, store.StepBeforeActivate, rec, func(r *model.Recipe) []model.Step { return r.BeforeActivate }); err != nil {
		return store.StatusFailed, err
	}

	if sv, err := a.Serving(ctx, in); err == nil && sv.Present && sv.Version != "" {
		r.Previous = sv.Version
		if err := e.st.SetPreviousVersion(bg, r.ID, sv.Version); err != nil {
			return store.StatusFailed, err
		}
	}

	// activate
	var undo Undo
	if err := e.stage(r, store.StepActivate, func() (err error) {
		undo, err = a.Activate(ctx, r)
		return err
	}); err != nil {
		var f *Failure
		if errors.As(err, &f) {
			return f.Status, err
		}
		return store.StatusFailed, err
	}

	revert := func(cause error) (string, error) {
		cctx, cancel := cleanupContext(ctx)
		defer cancel()
		return undo.Revert(cctx, cause)
	}

	// verify
	e.begin(r, store.StepVerify)
	verified, err := a.Verify(ctx, r)
	switch {
	case err != nil:
		e.end(r, store.StepFailed, err.Error())
		return revert(err)
	case !verified:
		e.end(r, store.StepSkipped, "nothing to watch")
	default:
		e.end(r, store.StepDone, "")
	}

	// after_activate: still able to go back, the previous version has not been released.
	if err := e.aroundActivation(ctx, r, store.StepAfterActivate, rec, func(r *model.Recipe) []model.Step { return r.AfterActivate }); err != nil {
		return revert(err)
	}

	// live
	e.begin(r, store.StepLive)
	cctx, cancel := cleanupContext(ctx)
	defer cancel()
	if err := undo.Commit(cctx); err != nil {
		r.Log.Warn("could not release the previous version: %v", err)
	}
	e.end(r, store.StepDone, "")
	return store.StatusSucceeded, nil
}

// aroundActivation runs the steps a recipe lists before or after the activation.
func (e *Engine) aroundActivation(ctx context.Context, r *Run, name string, rec *model.Recipe, pick func(*model.Recipe) []model.Step) error {
	var list []model.Step
	if rec != nil {
		list = pick(rec)
	}
	if r.Rollback {
		list = slices.DeleteFunc(slices.Clone(list), func(s model.Step) bool { return !s.OnRollback })
		if len(list) == 0 {
			e.skip(r, name, "a rollback replays only the steps that ask for it (on_rollback)")
			return nil
		}
	}
	if len(list) == 0 {
		e.skip(r, name, "")
		return nil
	}
	return e.stage(r, name, func() error {
		if name == store.StepBeforeActivate && !r.Rollback {
			if err := e.rehearse(ctx, r, list); err != nil {
				return err
			}
		}
		return e.runSteps(ctx, r, list, true, nil)
	})
}

// runSteps runs the steps of a recipe one after the other through the step runner. The runner receives what one step may
// see: the variables of the service, those of what it uses when the step runs around the activation (a migration needs
// the database URL), and only the secrets the step lists. With copies, the steps run on those instead of the
// databases they are the copies of (see rehearse).
func (e *Engine) runSteps(ctx context.Context, r *Run, list []model.Step, around bool, copies []copied) error {
	if e.o.Steps == nil {
		return errors.New("this agent has no step runner")
	}
	sc := r.a.StepContext(r)
	on := ""
	if copies != nil {
		on = " (rehearsal)"
	}
	for n, st := range list {
		name := st.Name
		if name == "" {
			name = fmt.Sprintf("step %d", n+1)
		}
		r.Log.Info("step %q%s: starting", name, on)
		started := e.now()
		req := steps.Request{
			Ref: r.Ref, Deployment: r.ID, Step: st, Version: r.Version,
			Env: r.Inputs.stepEnv(st, around), Produced: r.produced,
		}
		if around {
			req.Image, req.Network, req.ExtraNetworks, req.Volumes = sc.Image, sc.Network, sc.ExtraNetworks, sc.Volumes
		} else {
			if r.Workspace == "" && st.Run != nil {
				return fmt.Errorf("step %q needs the source of the deployment, which this deployment has none of", name)
			}
			req.Workspace = r.Workspace
		}
		onCopies(req.Env, copies)
		out := newLineWriter(r.Log, "["+name+"]")
		err := e.o.Steps.Run(ctx, req, out)
		out.flush()
		switch {
		case err == nil:
			r.Log.Info("step %q%s: done in %s", name, on, e.now().Sub(started).Round(1e6))
			if st.Run != nil && st.Run.Image.Build != "" {
				if r.produced == nil {
					r.produced = map[string]string{}
				}
				r.produced[name] = steps.BuiltImage(r.Ref, r.ID, name)
			}
		case st.ContinueOnFailure:
			r.Log.Warn("step %q failed, continuing: %v", name, err)
		default:
			r.Log.Error("step %q failed: %v", name, err)
			return fmt.Errorf("step %q failed: %w", name, err)
		}
	}
	return nil
}

// stage runs fn as the step name of the deployment: the record shows it running, then done or failed.
func (e *Engine) stage(r *Run, name string, fn func() error) error {
	e.begin(r, name)
	if err := fn(); err != nil {
		e.end(r, store.StepFailed, err.Error())
		return err
	}
	e.end(r, store.StepDone, "")
	return nil
}

// begin starts a step of the record. A step that cannot be recorded does not fail the deployment: its log and its final
// status are what it is judged by.
func (e *Engine) begin(r *Run, name string) {
	if err := e.st.BeginStep(context.Background(), r.ID, name, e.now()); err != nil {
		e.log.Error("record a deployment step", "id", r.ID, "step", name, "err", err)
	}
}

// end closes the running step of the record.
func (e *Engine) end(r *Run, status, detail string) {
	if err := e.st.EndStep(context.Background(), r.ID, status, clip(detail), e.now()); err != nil {
		e.log.Error("record a deployment step", "id", r.ID, "err", err)
	}
}

// skip records a step the deployment deliberately does not go through.
func (e *Engine) skip(r *Run, name, why string) {
	if err := e.st.SkipStep(context.Background(), r.ID, name, why, e.now()); err != nil {
		e.log.Error("record a deployment step", "id", r.ID, "step", name, "err", err)
	}
}

// SaveDetail writes the kind-specific record of the deployment. An activator calls it when it learns something worth
// keeping before the deployment ends (the digest it pulled).
func (r *Run) SaveDetail() {
	raw, err := json.Marshal(r.Detail)
	if err == nil {
		err = r.e.st.SetDetail(context.Background(), r.ID, raw)
	}
	if err != nil {
		r.e.log.Error("record deployment detail", "id", r.ID, "err", err)
	}
}

// finishRun records how a deployment ended: its status, the version that serves after it, and, for a deployment that was
// cancelled before it changed anything, the cancellation.
func (e *Engine) finishRun(r *Run, a Activator, id string, dep store.Deployment, status string, cause error) {
	bg := context.Background()
	e.mu.Lock()
	wasCancelled := e.cancelled[id]
	e.mu.Unlock()
	if wasCancelled && status == store.StatusFailed {
		status = store.StatusCancelled
		cause = errors.New("cancelled")
	}
	msg := ""
	if cause != nil {
		msg = cause.Error()
	}
	cur, err := e.st.GetDeployment(bg, id)
	if err != nil {
		cur = dep
	}
	serving, known := cur.ServingAfter(status)
	if !known && a != nil && r != nil {
		if sv, err := a.Serving(bg, r.Instance); err == nil {
			serving = sv.Version
		}
	}
	if r != nil {
		r.SaveDetail()
	}
	if err := e.st.Finish(bg, id, status, msg, serving, e.now()); err != nil {
		e.log.Error("record deployment result", "id", id, "err", err)
	}
	level := "info"
	if status != store.StatusSucceeded {
		level = "error"
	}
	e.event(id, level, "deployment %s", status)
	if done, err := e.st.GetDeployment(bg, id); err == nil {
		e.durations.observe(done)
		e.emitFinished(done)
	}
	e.announce(id)
}

// openWorkspace reads the source of the deployment into a workspace: downloaded from the request's source, or copied from
// the project's source directory.
func (e *Engine) openWorkspace(ctx context.Context, r *Run) error {
	if e.o.Workspaces == nil {
		return nil // the activator builds from the request's source itself
	}
	src := steps.WorkspaceSource{Archive: r.Request.Source}
	if r.Request.Source.URL == "" {
		if r.Project.Source == nil || r.Project.Source.Dir == "" {
			return fmt.Errorf("%w: the deployment has no source: give one with the request, or set source.dir in the project file", ErrNoBuild)
		}
		src.Dir = r.Project.Source.Dir
	}
	if c := r.Container(); c != nil && c.Build != nil {
		src.Hosts, src.MaxSourceBytes = c.Build.SourceHostList(), c.Build.MaxSourceBytes()
	}
	dir, err := e.o.Workspaces.Create(e.buildContext(ctx), r.ID, src)
	if err != nil {
		return err
	}
	r.Workspace = dir
	r.Log.Info("source ready")
	return nil
}

func (e *Engine) closeWorkspace(r *Run) {
	if r.Workspace == "" {
		return
	}
	if err := e.o.Workspaces.Remove(r.ID); err != nil {
		e.log.Warn("could not remove a workspace", "deployment", r.ID, "err", err)
	}
	r.Workspace = ""
}

// buildContext is ctx that also ends when the agent shuts down: a download or a build in progress is cancelled with it,
// a deployment that swaps containers is not.
func (e *Engine) buildContext(ctx context.Context) context.Context {
	bctx, cancel := context.WithCancel(ctx)
	context.AfterFunc(e.base, cancel)
	return bctx
}
