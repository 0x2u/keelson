package deploy

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// jobActivator deploys the jobs. One that only says what to run is a record, like a database. One with a `build` has an
// image, built, kept and removed like a container's; its deployment ends when the image is the version in force, and the
// scheduler starts every run from that version.
type jobActivator struct {
	*recordActivator
	images *containerActivator
}

func newJobActivator(e *Engine) *jobActivator {
	return &jobActivator{recordActivator: &recordActivator{e: e, kind: "job"}, images: newContainerActivator(e)}
}

// jobImage is a built job seen as the container service its image would be: what builds, finds and removes the images of
// a container then does it for the job's. Anything else is returned as it is.
func jobImage(in Instance) Instance {
	j, ok := in.Service.Spec.(*model.Job)
	if !ok || j.Build == nil {
		return in
	}
	svc := *in.Service
	svc.Spec = &model.Container{
		Common: j.Common, Image: in.Ref.JobImages(), Build: j.Build,
		// A run ends: there is no port to ask, nor a health to check.
		Run: &model.Run{Health: &model.Health{None: true}},
	}
	in.Service = &svc
	return in
}

// imageRun is the deployment of a built job as its images see it.
func imageRun(r *Run) *Run {
	view := *r
	view.Instance = jobImage(r.Instance)
	return &view
}

func (a *jobActivator) Resolve(ctx context.Context, in Instance, req Request) (Resolution, error) {
	if in.Build() == nil {
		return a.recordActivator.Resolve(ctx, in, req)
	}
	return a.images.Resolve(ctx, jobImage(in), req)
}

// Fetch builds the image, or checks that the one asked for is still here.
func (a *jobActivator) Fetch(ctx context.Context, r *Run) error {
	if r.Build() == nil {
		return nil
	}
	view := imageRun(r)
	err := a.images.Fetch(ctx, view)
	r.Detail = view.Detail
	return err
}

func (a *jobActivator) Activate(ctx context.Context, r *Run) (Undo, error) {
	undo, err := a.recordActivator.Activate(ctx, r)
	if err != nil || r.Build() == nil {
		return undo, err
	}
	return &jobUndo{Undo: undo, a: a, r: r}, nil
}

// jobUndo removes the images the job does not keep, once its new version is final. A run under way holds the image it
// started from: the engine refuses to remove that one.
type jobUndo struct {
	Undo
	a *jobActivator
	r *Run
}

func (u *jobUndo) Commit(ctx context.Context) error {
	u.a.images.pruneImages(ctx, imageRun(u.r))
	return u.Undo.Commit(ctx)
}

// Previous leaves out the versions of the other sort: the records of a job that was not built, or the images of one that
// is not any more.
func (a *jobActivator) Previous(ctx context.Context, in Instance, candidates []string) (string, error) {
	isImage := func(v string) bool { return strings.HasPrefix(v, in.Ref.JobImages()+":") }
	if in.Build() == nil {
		return a.recordActivator.Previous(ctx, in, slices.DeleteFunc(slices.Clone(candidates), isImage))
	}
	return a.images.Previous(ctx, jobImage(in), slices.DeleteFunc(slices.Clone(candidates), func(v string) bool { return !isImage(v) }))
}

// Promote carries the version in force to the other environment: the same image for a built job, which is then a version
// of that environment too.
func (a *jobActivator) Promote(ctx context.Context, from, to Instance) (Resolution, error) {
	if (from.Build() == nil) != (to.Build() == nil) {
		return Resolution{}, fmt.Errorf("%w: %s and %s are not both built from the source", ErrInvalidTarget, from.Ref, to.Ref)
	}
	res, err := a.recordActivator.Promote(ctx, from, to)
	if err != nil || to.Build() == nil {
		return res, err
	}
	if !strings.HasPrefix(res.Version, to.Ref.JobImages()+":") {
		return Resolution{}, fmt.Errorf("%w: %s has not been built yet", ErrNoVersion, from.Ref)
	}
	return res, a.e.st.RecordVersion(ctx, to.Ref, res.Version, store.OriginBuilt, a.e.now())
}
