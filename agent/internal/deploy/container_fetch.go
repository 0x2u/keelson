package deploy

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/store"
)

// Fetch makes the image of the deployment available on this server: built from source, or the check that an image built
// or received here is still on the engine, or a pull. Each has its own budget.
func (c *containerActivator) Fetch(ctx context.Context, r *Run) error {
	r.Detail.Image = r.Version
	switch {
	case r.Resolution.Build:
		return c.build(ctx, r)
	case r.Resolution.Local:
		pctx, cancel := context.WithTimeout(ctx, pullTimeout)
		defer cancel()
		if err := c.checkLocalImage(pctx, r.Version); err != nil {
			return err
		}
		r.Log.Info("using %s from this server (not pulled)", r.Version)
		r.Detail.Built = true
	default:
		pctx, cancel := context.WithTimeout(ctx, pullTimeout)
		defer cancel()
		repo, tagOrDigest := splitImage(r.Version)
		auth, err := c.e.registryAuth(repo)
		if err != nil {
			return err
		}
		r.Log.Info("pulling %s", r.Version)
		if err := c.e.eng.Pull(pctx, repo, tagOrDigest, auth, func(s string) { r.Log.Info("%s", s) }); err != nil {
			if !c.handBuilt(pctx, repo, auth, err, r.Version) {
				return err
			}
			r.Log.Warn("%s is in no registry (%v): using the image of that name on this server", r.Version, err)
		}
	}
	r.Detail.Digest = c.digestOf(ctx, r.Version)
	return nil
}

// build builds the image of the commit through the shared build queue: the deployments and the steps that build wait
// for the same slots. The image exists here from the moment the build ends, whatever becomes of the deployment: when its
// steps or its health check fail and the operator fixes the cause, deploying the same version must use this image, not
// ask a registry.
func (c *containerActivator) build(ctx context.Context, r *Run) error {
	b := c.e.o.Builder
	if b == nil {
		return ErrNoBuild
	}
	bctx := c.e.buildContext(ctx)
	r.Log.Info("waiting for a build slot")
	release, err := b.Acquire(bctx)
	if err != nil {
		if errors.Is(err, build.ErrBuildQueueFull) {
			return fmt.Errorf("%w: too many builds wait on this server", err)
		}
		return err
	}
	defer release()

	req, err := c.buildRequest(ctx, r.Instance, r.Request, r.Workspace)
	if err != nil {
		return err
	}
	before := c.e.danglingImages(bctx)
	ref, err := b.Build(bctx, req, func(level, msg string) { c.e.event(r.ID, level, "%s", msg) })
	if err != nil {
		return err
	}
	if ref != r.Version {
		return fmt.Errorf("the build produced %s, not the %s that was asked for", ref, r.Version)
	}
	rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), cleanupTimeout)
	defer cancel()
	if err := c.e.st.RecordVersion(rctx, r.Ref, ref, store.OriginBuilt, c.e.now()); err != nil {
		return fmt.Errorf("record the new version: %w", err)
	}
	c.e.removeOldBuildLeftovers(bctx, r.ID, before)
	r.Detail.Built = true
	r.Detail.Digest = ""
	return nil
}

// checkLocalImage makes sure an image that must not be pulled is on this server.
func (c *containerActivator) checkLocalImage(ctx context.Context, ref string) error {
	if _, err := c.e.eng.ImageRepoDigests(ctx, ref); err != nil {
		if docker.IsNotFound(err) {
			return fmt.Errorf("the image %s was built on this server and is not here any more (older images are removed after keep_images deployments)", ref)
		}
		return fmt.Errorf("look for the local image %s: %w", ref, err)
	}
	return nil
}

// handBuilt says whether an image whose pull failed is one built by hand on this server (`docker build -t name:local`,
// `docker load`): a Docker Hub name, asked without credentials, that the registry does not have, and that the engine has.
// Such an image is in no registry, so it can only be used as it is. Another failure (a registry that does not answer, a
// private registry that refuses) stays a failure: a stale local copy is not deployed in place of the version asked.
func (c *containerActivator) handBuilt(ctx context.Context, repo, auth string, pullErr error, ref string) bool {
	if !docker.IsNotFound(pullErr) || auth != "" || registryHost(repo) != "docker.io" {
		return false
	}
	_, err := c.e.eng.ImageRepoDigests(ctx, ref)
	return err == nil
}

// digestOf is the registry digest the engine knows the image by, "" when it has none (an image built here) or the engine
// cannot say: it only makes a later promotion exact.
func (c *containerActivator) digestOf(ctx context.Context, ref string) string {
	repo, _ := splitImage(ref)
	digests, err := c.e.eng.ImageRepoDigests(ctx, ref)
	if err != nil {
		return ""
	}
	for _, rd := range digests {
		if r, d, ok := strings.Cut(rd, "@"); ok && r == repo {
			return d
		}
	}
	return ""
}

// danglingImages are the ids of the untagged leaf images now on the engine; nil when they cannot be listed.
func (e *Engine) danglingImages(ctx context.Context) map[string]bool {
	imgs, err := e.eng.ListDanglingImages(ctx)
	if err != nil {
		return nil
	}
	out := make(map[string]bool, len(imgs))
	for _, img := range imgs {
		out[img.ID] = true
	}
	return out
}

// removeOldBuildLeftovers removes, after a successful build, the untagged images that were already there when it started:
// the stages the builds before it left behind, which nothing needs. What this build left stays, because the next one
// reuses its cached layers (a Next.js dependency install is minutes), and goes after that one. Without it every multi-stage
// build keeps a few hundred megabytes for ever. The engine refuses to remove an image a container uses, and nothing is
// forced. It never fails a build: what it cannot do is reported.
func (e *Engine) removeOldBuildLeftovers(ctx context.Context, id string, before map[string]bool) {
	if len(before) == 0 {
		return
	}
	now := e.danglingImages(ctx)
	removed := 0
	for imgID := range before {
		if !now[imgID] {
			continue
		}
		switch err := e.eng.RemoveImage(ctx, imgID); {
		case err == nil:
			removed++
		case errors.Is(err, docker.ErrImageInUse):
		default:
			e.event(id, "warn", "could not remove an image left by an earlier build: %v", err)
		}
	}
	if removed > 0 {
		e.event(id, "info", "removed %s left by earlier builds", plural(removed, "untagged image"))
	}
}

func plural(n int, noun string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", noun)
	}
	return fmt.Sprintf("%d %ss", n, noun)
}
