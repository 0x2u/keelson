package deploy

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/steps"
	"github.com/0x2u/keelson/agent/internal/store"
)

// siteActivator deploys the services of kind static and files: a version is a directory of files under
// <data>/sites/<Base>, the version that serves is the target of the link `current` beside them, and the proxy serves that
// link. The two kinds differ only in how the files of a version are made (Fetch) and checked (Verify).
type siteActivator struct {
	e    *Engine
	kind string
}

func newSiteActivator(e *Engine, kind string) *siteActivator { return &siteActivator{e: e, kind: kind} }

func (s *siteActivator) Kind() string { return s.kind }

// dir is where the versions of the instance live.
func (s *siteActivator) dir(in Instance) string { return sitesDir(s.e.o.DataDir, in.Ref) }

// keep is how many versions stay after a deployment.
func (s *siteActivator) keep(in Instance) int {
	switch sp := in.Service.Spec.(type) {
	case *model.Static:
		return sp.KeepVersions()
	case *model.Files:
		return sp.KeepVersions()
	}
	return model.DefaultKeepVersions
}

// Resolve names the version to deploy: one that exists here (a rollback, a retry, a promotion) or a new one made from a
// commit or from the project's source directory.
func (s *siteActivator) Resolve(_ context.Context, in Instance, req Request) (Resolution, error) {
	version, buildIt, err := resolveID(s.e, in, req)
	if err != nil {
		return Resolution{}, err
	}
	if !buildIt && !isDir(filepath.Join(s.dir(in), version)) {
		return Resolution{}, fmt.Errorf("%w: %s of %s", ErrNoVersion, version, in.Ref)
	}
	return Resolution{Version: version, Local: !buildIt, Build: buildIt}, nil
}

// Fetch publishes the files of a new version into its directory, whole or not at all; a version that exists is only
// checked. A failure leaves `current` where it was.
func (s *siteActivator) Fetch(ctx context.Context, r *Run) error {
	dest := s.dir(r.Instance)
	if !r.Resolution.Build {
		if !isDir(filepath.Join(dest, r.Version)) {
			return fmt.Errorf("%w: %s of %s was removed", ErrNoVersion, r.Version, r.Ref)
		}
		r.Log.Info("using version %s from this server", r.Version)
		return nil
	}
	if r.Workspace == "" {
		return errors.New("the deployment has no workspace to publish from")
	}
	globs, err := s.collect(ctx, r)
	if err != nil {
		return err
	}
	if err := steps.PublishVersion(r.Workspace, globs, dest, r.Version); err != nil {
		return err
	}
	r.Log.Info("published version %s", r.Version)
	rctx, cancel := cleanupContext(ctx)
	defer cancel()
	if err := s.e.st.RecordVersion(rctx, r.Ref, r.Version, store.OriginPublished, s.e.now()); err != nil {
		return fmt.Errorf("record the new version: %w", err)
	}
	return nil
}

// collect makes the files of the version in the workspace and returns the globs that select them. A static service
// published what its before_build steps made, which the engine has run; a files service runs its own steps here.
func (s *siteActivator) collect(ctx context.Context, r *Run) ([]string, error) {
	switch sp := r.Service.Spec.(type) {
	case *model.Static:
		return sp.From, nil
	case *model.Files:
		if len(sp.Steps) > 0 {
			if err := s.e.runSteps(ctx, r, sp.Steps, false, nil); err != nil {
				return nil, err
			}
		}
		return localGlobs(sp), nil
	}
	return nil, fmt.Errorf("%s is not a %s service", r.Ref, s.kind)
}

func (s *siteActivator) StepContext(*Run) StepContext { return StepContext{} }

// siteState is the state to record for the version that serves.
func (s *siteActivator) siteState(ref model.Ref, version string) store.ServiceState {
	return store.ServiceState{Ref: ref, Kind: s.kind, Version: version}
}

// point switches `current` to version and the state of the service with it, together: the proxy serves the link, and
// the state is what says the service has something to serve.
func (s *siteActivator) point(ctx context.Context, ref model.Ref, dir, version string) error {
	if err := steps.Activate(dir, version); err != nil {
		return err
	}
	return s.e.switchTraffic(ctx, s.siteState(ref, version))
}

// Activate makes the version serve by switching the link, then tells the proxy and the state. If that fails the link goes
// back to what it pointed at.
func (s *siteActivator) Activate(ctx context.Context, r *Run) (Undo, error) {
	dir := s.dir(r.Instance)
	prev, err := steps.Current(dir)
	if err != nil {
		return nil, err
	}
	if err := s.point(ctx, r.Ref, dir, r.Version); err != nil {
		if prev != "" {
			if rerr := steps.Activate(dir, prev); rerr != nil {
				return nil, failure(store.StatusRollbackFailed, "%v; put %s back: %v", err, prev, rerr)
			}
		} else {
			_ = os.Remove(filepath.Join(dir, "current"))
		}
		return nil, err
	}
	r.Log.Info("%s serves %s", r.Ref, r.Version)
	return &siteUndo{s: s, r: r, dir: dir, prev: prev}, nil
}

// siteUndo is a version that serves and may still go back to the one it replaced.
type siteUndo struct {
	s    *siteActivator
	r    *Run
	dir  string
	prev string
}

// Revert puts the link back on the previous version. Without one nothing can serve instead, so the new version stays and
// the deployment fails.
func (u *siteUndo) Revert(ctx context.Context, cause error) (string, error) {
	if u.prev == "" {
		u.r.Log.Warn("nothing was serving before this version, so there is no previous version to go back to: %s stays", u.r.Version)
		return store.StatusFailed, fmt.Errorf("the new version failed and nothing was serving before it: %w", cause)
	}
	u.r.Log.Info("putting %s back", u.prev)
	if err := u.s.point(ctx, u.r.Ref, u.dir, u.prev); err != nil {
		return store.StatusRollbackFailed, fmt.Errorf("%v; rollback failed: %w", cause, err)
	}
	return store.StatusRolledBack, cause
}

// Commit prunes the versions beyond keep, never the one that serves nor the one it replaced.
func (u *siteUndo) Commit(context.Context) error {
	return steps.Prune(u.dir, u.s.keep(u.r.Instance), u.prev)
}

// Verify checks that the version is whole and has what the file says it serves: its directory, and the index of a static
// site. There is nothing to watch over time: the proxy reads files.
func (s *siteActivator) Verify(_ context.Context, r *Run) (bool, error) {
	root := filepath.Join(s.dir(r.Instance), r.Version)
	if !isDir(root) {
		return false, fmt.Errorf("version %s is not on this server", r.Version)
	}
	if sp, ok := r.Service.Spec.(*model.Static); ok && sp.Serve != nil && sp.Serve.Index != "" {
		rel, err := cleanRel(sp.Serve.Index)
		if err != nil {
			return false, fmt.Errorf("serve.index %q: %w", sp.Serve.Index, err)
		}
		if fi, err := os.Stat(filepath.Join(root, rel)); err != nil || fi.IsDir() {
			return false, fmt.Errorf("the version has no %s, which serve.index names", sp.Serve.Index)
		}
	}
	return true, nil
}

// Serving says which version the link points at.
func (s *siteActivator) Serving(_ context.Context, in Instance) (Serving, error) {
	dir := s.dir(in)
	cur, err := steps.Current(dir)
	if err != nil {
		return Serving{}, err
	}
	if cur == "" || !isDir(filepath.Join(dir, cur)) {
		return Serving{Version: cur}, nil
	}
	return Serving{Version: cur, Present: true, Running: true}, nil
}

// Previous is the first of the versions that served before that is still on disk; with none of them, the newest version
// older than the current.
func (s *siteActivator) Previous(_ context.Context, in Instance, candidates []string) (string, error) {
	dir := s.dir(in)
	for _, v := range candidates {
		if isDir(filepath.Join(dir, v)) {
			return v, nil
		}
	}
	v, err := steps.Previous(dir)
	if errors.Is(err, steps.ErrNoPrevious) {
		return "", nil
	}
	return v, err
}

// Promote copies the version that serves in from into the versions of to, under the same id, and records it there.
func (s *siteActivator) Promote(ctx context.Context, from, to Instance) (Resolution, error) {
	sv, err := s.Serving(ctx, from)
	if err != nil {
		return Resolution{}, err
	}
	if !sv.Present {
		return Resolution{}, fmt.Errorf("%w: nothing serves in %s", ErrNoVersion, from.Ref)
	}
	dst := filepath.Join(s.dir(to), sv.Version)
	if !isDir(dst) {
		if err := copyVersion(filepath.Join(s.dir(from), sv.Version), dst); err != nil {
			return Resolution{}, fmt.Errorf("copy %s to %s: %w", sv.Version, to.Ref, err)
		}
	}
	if err := s.e.st.RecordVersion(ctx, to.Ref, sv.Version, store.OriginPublished, s.e.now()); err != nil {
		return Resolution{}, err
	}
	return Resolution{Version: sv.Version, Local: true}, nil
}

// Recover finishes a deployment cut short by what the link says. The link and the state are reconciled first: whichever
// version the link points at is the one that serves, so the state and the proxy are made to say it. A link on the version
// of the deployment means it was activated; any other means the previous version kept serving.
func (s *siteActivator) Recover(ctx context.Context, d store.Deployment, in Instance) (string, error) {
	dir := s.dir(in)
	cur, err := steps.Current(dir)
	if err != nil {
		return "", err
	}
	log := Log{e: s.e, id: d.ID}
	if cur != "" {
		st, err := s.e.st.GetServiceState(ctx, in.Ref)
		if err != nil && !isNotFound(err) {
			return "", err
		}
		if err != nil || st.Version != cur {
			log.Warn("the state said %q but the link points at %s: making the state agree", st.Version, cur)
			if err := s.e.switchTraffic(ctx, s.siteState(in.Ref, cur)); err != nil {
				return "", err
			}
		}
	}
	if cur != "" && cur == d.Version {
		log.Warn("interrupted by an agent restart after the new version took over: it is serving")
		return store.StatusSucceeded, nil
	}
	log.Warn("interrupted by an agent restart before the link was switched; the previous version, if any, kept serving")
	return store.StatusFailed, errors.New("interrupted: agent restarted")
}

// Remove deletes every version of the service and its state, for a generated environment that goes away.
func (s *siteActivator) Remove(ctx context.Context, in Instance) error {
	if err := os.RemoveAll(s.dir(in)); err != nil {
		return err
	}
	return s.e.st.DeleteServiceState(ctx, in.Ref)
}
