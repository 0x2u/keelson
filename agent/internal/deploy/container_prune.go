package deploy

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// isNotFound reports whether err is the store saying a row does not exist.
func isNotFound(err error) bool { return errors.Is(err, store.ErrNotFound) }

// pruneImages removes the old images of the service after a successful deployment: only the versions most recently
// deployed (keep_images, the one just deployed included), the one that serves, and those another environment of the same
// repository serves or can go back to stay. It never fails a deployment, which has already succeeded: what it cannot do
// is reported.
//
// What counts as deployed is the history of successful deployments, so an image pulled for a failed attempt is old from
// the start. An image no deployment asked for is somebody else's and is left alone, whatever its repository. The engine
// refuses to remove an image a container uses, and the agent never forces it.
func (c *containerActivator) pruneImages(ctx context.Context, r *Run) {
	protected, err := c.keptVersions(ctx, r)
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

// keptVersions are the references of the images that stay: the deployed version, the most recent ones that succeeded
// before it (up to keep_images in all), and what every other service or environment of the repository serves and keeps to
// go back to (the images of a repository are shared by the environments that run it: a preview must not take those of
// production).
func (c *containerActivator) keptVersions(ctx context.Context, r *Run) (map[string]bool, error) {
	return c.keptVersionsN(ctx, r, r.Container().Run.ImagesToKeep())
}

// keptVersionsN is keptVersions for a given number of images to keep (the service's own, or the builder's ceiling).
func (c *containerActivator) keptVersionsN(ctx context.Context, r *Run, keep int) (map[string]bool, error) {
	if keep < 1 {
		keep = model.DefaultKeepImages
	}
	recent, err := c.e.st.Succeeded(ctx, r.Ref, 50)
	if err != nil {
		return nil, err
	}
	// The deployment under way is not in the history yet: it is protected by name, then the newest before it.
	protected := map[string]bool{r.Version: true}
	digests := map[string]string{r.Version: r.Detail.Digest}
	for _, dep := range recent {
		if len(protected) >= keep {
			break
		}
		protected[dep.Version] = true
		digests[dep.Version] = deploymentDigest(dep)
	}
	instances, err := c.e.allInstances(ctx)
	if err != nil {
		return nil, err
	}
	repo, _ := repository(r.Instance)
	for _, in := range instances {
		in = jobImage(in)
		if in.Ref == r.Ref || in.Container() == nil {
			continue
		}
		if other, _ := repository(in); other != repo {
			continue
		}
		kept, err := c.e.versionsToKeep(ctx, in)
		if err != nil {
			return nil, err
		}
		for _, dep := range kept {
			protected[dep.Version] = true
			digests[dep.Version] = deploymentDigest(dep)
		}
	}
	states, err := c.e.st.ServiceStates(ctx, "")
	if err != nil {
		return nil, err
	}
	for _, st := range states {
		if (st.Kind == "container" || st.Kind == "job") && st.Version != "" {
			protected[st.Version] = true
			var detail stateDetail
			if json.Unmarshal(st.Detail, &detail) == nil && !detail.Built {
				digests[st.Version] = detail.Digest
			}
		}
	}
	// The engine knows an image pulled by digest, and one a tag has since left, as "repository@sha256:…".
	for _, version := range slices.Collect(maps.Keys(protected)) {
		repo, tagOrDigest := splitImage(version)
		if strings.Contains(version, "@") {
			protected[repo+"@"+tagOrDigest] = true
		}
		if d := digests[version]; d != "" {
			protected[repo+"@"+d] = true
		}
	}
	return protected, nil
}

// ownReferences are the references of a repository the agent put on the engine: those of its deployments, whatever became
// of them, and of its builds.
func (c *containerActivator) ownReferences(ctx context.Context, repo string) (map[string]bool, error) {
	versions, err := c.e.st.VersionsOf(ctx, repo)
	if err != nil {
		return nil, err
	}
	own := map[string]bool{}
	for _, v := range versions {
		own[v.Version] = true
		if d := deploymentDigest(v); d != "" {
			own[repo+"@"+d] = true
		}
	}
	return own, nil
}

// pruneRepo removes the local images of one repository the agent put there and none of whose references is protected,
// and returns how many images went. An image a container still uses is left.
func (c *containerActivator) pruneRepo(ctx context.Context, repo string, protected map[string]bool) (int, error) {
	own, err := c.ownReferences(ctx, repo)
	if err != nil {
		return 0, err
	}
	images, err := c.e.eng.ListImages(ctx, repo)
	if err != nil {
		return 0, err
	}
	removed := 0
	var failed error
	for _, img := range images {
		refs := append(append([]string{}, img.RepoTags...), img.RepoDigests...)
		if keepsImage(refs, protected) {
			continue
		}
		gone := false
		for _, ref := range refs {
			if !own[ref] {
				continue
			}
			switch err := c.e.eng.RemoveImage(ctx, ref); {
			case err == nil:
				gone = true
			case errors.Is(err, docker.ErrImageInUse):
				// A container still runs it: leave it, whatever the history says.
			default:
				failed = err
			}
		}
		if gone {
			removed++
		}
	}
	return removed, failed
}

// keepsImage reports whether any reference of an image is a protected one.
func keepsImage(refs []string, protected map[string]bool) bool {
	for _, r := range refs {
		if protected[r] {
			return true
		}
	}
	return false
}
