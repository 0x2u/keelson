package api

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/docker"
)

// cleanupTimeout bounds one clean up: the engine removes gigabytes of cache at the disk's pace.
const cleanupTimeout = 5 * time.Minute

// cleanupPlan is what POST /v2/system/cleanup would remove of what the engine stores; nil when this agent cannot clean up.
func (s *Server) cleanupPlan(ctx context.Context, du *docker.DiskUsage) *apitypes.CleanupPlan {
	if s.d.Engine == nil {
		return nil
	}
	unused, err := s.d.Engine.UnusedImages(ctx, du.All)
	if err != nil {
		s.log.Warn("could not tell which images nothing needs", "err", err)
		return nil
	}
	plan := &apitypes.CleanupPlan{Images: make([]apitypes.UnusedImage, 0, len(unused))}
	for _, im := range unused {
		tags := im.Tags
		if tags == nil {
			tags = []string{}
		}
		plan.Images = append(plan.Images, apitypes.UnusedImage{ID: im.ID, Tags: tags, Created: time.Unix(im.Created, 0).UTC(), Size: im.Size})
		plan.ImageBytes += im.Size
	}
	return plan
}

// systemCleanup is POST /v2/system/cleanup: it removes the images named that are still unused, and the build cache when
// asked, while no build runs. Volumes are never touched.
func (s *Server) systemCleanup(w http.ResponseWriter, r *http.Request) {
	if s.d.Engine == nil || s.d.Docker == nil {
		unavailable(w, "the container engine")
		return
	}
	var req apitypes.CleanupRequest
	if !decode(w, r, &req, true) {
		return
	}
	if len(req.Images) == 0 && !req.BuildCache {
		writeError(w, apitypes.CodeInvalid, "nothing to clean up: name images or ask for the build cache")
		return
	}
	// Not the request's context: a client that gives up does not leave the removal half done.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), cleanupTimeout)
	defer cancel()
	var done deploy.Cleaned
	var err error
	run := func() {
		var du *docker.DiskUsage
		if du, err = s.d.Docker.DiskUsage(ctx); err == nil {
			done, err = s.d.Engine.CleanUp(ctx, du.All, req.Images, req.BuildCache)
		}
	}
	if s.d.Builds == nil {
		run()
	} else if !s.d.Builds.Idle(run) {
		writeError(w, apitypes.CodeConflict, "a build is running: clean up when it has ended")
		return
	}
	s.dfMu.Lock()
	s.dfData = nil
	s.dfMu.Unlock()
	noteAudit(r, fmt.Sprintf("%d images (%d bytes) and %d bytes of build cache removed", done.Images, done.ImageBytes, done.CacheBytes))
	out := apitypes.CleanupResult{Images: done.Images, ImageBytes: done.ImageBytes, BuildCacheBytes: done.CacheBytes}
	if err != nil {
		if done == (deploy.Cleaned{}) {
			s.fail(w, r, err)
			return
		}
		out.Error = err.Error()
	}
	writeJSON(w, r, http.StatusOK, out)
}
