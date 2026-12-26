package deploy

import (
	"context"

	"github.com/0x2u/keelson/agent/internal/store"
)

// A server that builds a service for another one (build.on names it, another server runs the service) runs a short
// deployment of it: the source, the build, and nothing else. The image is recorded as built here, so that the server that
// runs the service can fetch it (POST /v2/artifacts/export) and deploy it as an image already on its engine. What the
// service needs to run (its environment file, its connections, its routes, its port) is not this server's business.

// finishBuildOnly ends the deployment of a service this server only builds: the steps that activate it are skipped, the
// old images of the service go beyond the builder's keep_images, and the deployment has succeeded.
func (e *Engine) finishBuildOnly(ctx context.Context, r *Run) string {
	const why = "this server only builds the service"
	for _, step := range []string{store.StepScan, store.StepBeforeActivate, store.StepActivate, store.StepVerify, store.StepAfterActivate, store.StepLive} {
		e.skip(r, step, why)
	}
	if p, ok := r.a.(buildPruner); ok {
		cctx, cancel := cleanupContext(ctx)
		defer cancel()
		p.pruneBuilt(cctx, r)
	}
	r.Log.Info("built %s here: it is ready to be handed to the server that runs the service", r.Version)
	return store.StatusSucceeded
}

// buildPruner removes the old images a builder keeps of a service it does not run.
type buildPruner interface {
	pruneBuilt(ctx context.Context, r *Run)
}

// pruneBuilt keeps the newest keep_images images of the service on a builder (platform.build_limits.keep_images), the one
// just built included. Nothing else on this server refers to them, and the engine refuses to remove an image a container
// uses. It never fails the deployment.
func (c *containerActivator) pruneBuilt(ctx context.Context, r *Run) {
	keep := c.e.config().Server.BuildCeilings().KeepImages
	protected, err := c.keptVersionsN(ctx, r, keep)
	if err != nil {
		r.Log.Warn("could not read the history to prune old images: %v", err)
		return
	}
	repo, _ := repository(r.Instance)
	n, err := c.pruneRepo(ctx, repo, protected)
	if n > 0 {
		r.Log.Info("removed %s", plural(n, "old image"))
	}
	if err != nil {
		r.Log.Warn("could not remove some old images: %v", err)
	}
}

// buildOnly is the error for something done to a service this server only builds.
func buildOnly(in Instance, done string) error {
	return &buildOnlyError{ref: in.Ref.String(), done: done}
}

type buildOnlyError struct{ ref, done string }

func (e *buildOnlyError) Error() string {
	return ErrBuildOnly.Error() + ": " + e.ref + " is run by another server and cannot be " + e.done + " here"
}

func (e *buildOnlyError) Unwrap() error { return ErrBuildOnly }
