package deploy

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// The clean up an operator asks for: images Keelson built that nothing needs any more, and the engine's build cache. A
// deployment already removes the old images of its own service; what is left over is what no later deployment comes to
// remove (a service removed from the configuration or no longer built here, the stages of its builds). Nothing else is
// ever offered: not a pulled image, not one built or tagged by hand, no container and no volume.

// recentImage is how old an image must be to be offered: a newer one may be on its way to being deployed.
const recentImage = time.Hour

// UnusedImages are those of images, every one the engine stores, that Keelson built, that no container was made from and
// that no service keeps to run or to roll back to.
func (e *Engine) UnusedImages(ctx context.Context, images []docker.StoredImage) ([]docker.StoredImage, error) {
	protected, repos, err := e.imagesInUse(ctx)
	if err != nil {
		return nil, err
	}
	stages, err := e.buildStages()
	if err != nil {
		return nil, err
	}
	var out []docker.StoredImage
	for _, img := range images {
		if img.Used || e.now().Sub(time.Unix(img.Created, 0)) < recentImage {
			continue
		}
		if keepsImage(img.Tags, protected) || keepsImage(img.Digests, protected) || !builtHere(img, repos, stages) {
			continue
		}
		out = append(out, img)
	}
	return out, nil
}

// builtHere reports whether Keelson made the image. Every name it has must be that of a build (a commit), so that an
// image someone tagged for their own use stays; images built before the agent labelled them are known by the repository of
// a service that builds, and the untagged stages of a build by the record of what builds left (build_leftovers.go).
func builtHere(img docker.StoredImage, repos, stages map[string]bool) bool {
	if len(img.Tags) == 0 {
		return len(img.Digests) == 0 && stages[img.ID]
	}
	for _, t := range img.Tags {
		repo, tag := splitImage(t)
		if !build.ValidSHA(tag) {
			return false
		}
		if img.Labels[model.LabelBuilt] != "true" && (!repos[repo] || len(img.Digests) > 0) {
			return false
		}
	}
	return true
}

// imagesInUse returns the references that stay (what each service keeps to run and roll back to, what serves, and what is
// about to be deployed) and the repositories of the services that build.
func (e *Engine) imagesInUse(ctx context.Context) (protected, repos map[string]bool, err error) {
	instances, err := e.allInstances(ctx)
	if err != nil {
		return nil, nil, err
	}
	protected, repos = map[string]bool{}, map[string]bool{}
	for _, in := range instances {
		in = jobImage(in)
		ct := in.Container()
		if ct == nil {
			continue
		}
		if ct.Build != nil {
			repo, _ := repository(in)
			repos[repo] = true
		}
		kept, err := e.versionsToKeep(ctx, in)
		if err != nil {
			return nil, nil, err
		}
		for _, d := range kept {
			protected[d.Version] = true
		}
	}
	states, err := e.st.ServiceStates(ctx, "")
	if err != nil {
		return nil, nil, err
	}
	for _, s := range states {
		protected[s.Version] = true
	}
	pending, err := e.st.Pending(ctx)
	if err != nil {
		return nil, nil, err
	}
	running, err := e.st.Running(ctx)
	if err != nil {
		return nil, nil, err
	}
	for _, d := range append(pending, running...) {
		protected[d.Version] = true
	}
	delete(protected, "")
	return protected, repos, nil
}

// versionsToKeep are the last deployments of a container service whose images it keeps to run and to roll back to
// (keep_images, or the builder's ceiling for a service this server only builds), one per version.
func (e *Engine) versionsToKeep(ctx context.Context, in Instance) ([]store.Deployment, error) {
	keep := in.Container().Run.ImagesToKeep()
	if in.BuildOnly {
		keep = e.config().Server.BuildCeilings().KeepImages
	}
	recent, err := e.st.Succeeded(ctx, in.Ref, 50)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var out []store.Deployment
	for _, d := range recent {
		if len(out) >= max(keep, 1) {
			break
		}
		if !seen[d.Version] {
			seen[d.Version] = true
			out = append(out, d)
		}
	}
	return out, nil
}

// buildStages are the untagged images the builds of the services left (build_leftovers.go).
func (e *Engine) buildStages() (map[string]bool, error) {
	e.leftoversMu.Lock()
	defer e.leftoversMu.Unlock()
	claims, err := e.readLeftovers()
	if err != nil {
		return nil, fmt.Errorf("read which images the builds left: %w", err)
	}
	out := map[string]bool{}
	for _, ids := range claims {
		for _, id := range ids {
			out[id] = true
		}
	}
	return out, nil
}

// Cleaned is what a clean up removed.
type Cleaned struct {
	Images     int
	ImageBytes int64
	CacheBytes int64
}

// CleanUp removes those of the unused images whose ids are asked for (what was shown to whoever asked: an image that
// became needed since, or appeared since, stays) and, with cache, the build cache. The caller makes sure that no build
// runs meanwhile. What could not be removed is in the error, beside what was.
func (e *Engine) CleanUp(ctx context.Context, images []docker.StoredImage, ids []string, cache bool) (Cleaned, error) {
	var done Cleaned
	unused, err := e.UnusedImages(ctx, images)
	if err != nil {
		return done, err
	}
	var failed []error
	for _, img := range unused {
		if !slices.Contains(ids, img.ID) {
			continue
		}
		refs := img.Tags
		if len(refs) == 0 {
			refs = []string{img.ID}
		}
		gone := true
		for _, ref := range refs {
			switch err := e.eng.RemoveImage(ctx, ref); {
			case err == nil:
			case errors.Is(err, docker.ErrImageInUse):
				gone = false // a container was made from it since, or another image was built on it
			default:
				gone = false
				failed = append(failed, err)
			}
		}
		if gone {
			done.Images++
			done.ImageBytes += img.Size
		}
	}
	if cache {
		done.CacheBytes, err = e.eng.PruneBuildCache(ctx, 0)
		if err != nil {
			failed = append(failed, fmt.Errorf("prune the build cache: %w", err))
		}
	}
	return done, errors.Join(failed...)
}
