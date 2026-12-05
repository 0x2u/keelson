package deploy

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
)

// A multi-stage build leaves the images of its stages behind, untagged: the cache of the next build of the same service
// (a dependency install of minutes). Each service keeps the ones its latest build left or reused; what an earlier build of
// it left and this one did not use goes. An image no service claims (left before this record existed, or by a build by
// hand) goes once it is older than leftoverGrace, so a build of one service never removes another's cache, and the disk
// does not keep every build's stages for ever.

// leftoverGrace is how old an untagged image that no service claims must be before a build removes it.
const leftoverGrace = 7 * 24 * time.Hour

// leftoversFile, under the agent's data directory, records which untagged images each service's latest build left.
const leftoversFile = "build-leftovers.json"

// stepImage matches the line the engine's builder prints for the image of each step it ran or found in its cache.
var stepImage = regexp.MustCompile(`^\s*---> ([0-9a-f]{12})\s*$`)

// shortID is the 12 characters the builder prints for an image id ("sha256:<64 hex>" or the bare hex).
func shortID(id string) string {
	id = strings.TrimPrefix(id, "sha256:")
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

// leftoverPlan is what a build of `owner` decides: the untagged images to remove, and what each service claims after it.
// claims are the images each service's latest build left (by service ref); dangling the untagged leaf images on the engine
// now, with when each was created; used the ones this build created or reused.
func leftoverPlan(claims map[string][]string, owner string, dangling map[string]time.Time, used map[string]bool, now time.Time) (remove []string, next map[string][]string) {
	next = make(map[string][]string, len(claims)+1)
	held := map[string]bool{}
	for o, ids := range claims {
		if o == owner {
			continue
		}
		for _, id := range ids {
			if _, ok := dangling[id]; ok {
				next[o] = append(next[o], id)
				held[id] = true
			}
		}
	}
	for id := range used {
		if _, ok := dangling[id]; ok {
			next[owner] = append(next[owner], id)
			held[id] = true
		}
	}
	mine := map[string]bool{}
	for _, id := range claims[owner] {
		mine[id] = true
	}
	for id, created := range dangling {
		// What another service claims, or this build used, is held above.
		if !held[id] && (mine[id] || now.Sub(created) > leftoverGrace) {
			remove = append(remove, id)
		}
	}
	for o := range next {
		slices.Sort(next[o])
	}
	slices.Sort(remove)
	return remove, next
}

// buildSeen collects, from a build's output, the short ids of the images of its steps. Partial is set when the output was
// cut (a long build): a step it did not print may have reused an image, so none of the service's is taken for unused.
type buildSeen struct {
	ids     map[string]bool
	partial bool
}

func (s *buildSeen) note(level, line string) {
	if level == "warn" && strings.HasPrefix(line, "build output truncated") {
		s.partial = true
	}
	if m := stepImage.FindStringSubmatch(line); m != nil {
		if s.ids == nil {
			s.ids = map[string]bool{}
		}
		s.ids[m[1]] = true
	}
}

// danglingImages are the untagged leaf images now on the engine, with when each was created; nil when they cannot be listed.
func (e *Engine) danglingImages(ctx context.Context) map[string]time.Time {
	imgs, err := e.eng.ListDanglingImages(ctx)
	if err != nil {
		return nil
	}
	out := make(map[string]time.Time, len(imgs))
	for _, img := range imgs {
		out[img.ID] = time.Unix(img.Created, 0)
	}
	return out
}

// settleBuildLeftovers runs after a successful build of `owner`: it records the untagged images the build left or reused
// (those that were not there before it, and those whose step it printed) as the service's, and removes the ones an earlier
// build of the same service left that this one did not use, and the old ones nobody claims. The engine refuses to remove an
// image a container uses, and nothing is forced. It never fails a build: what it cannot do is reported.
func (e *Engine) settleBuildLeftovers(ctx context.Context, id, owner string, before map[string]time.Time, seen *buildSeen) {
	dangling := e.danglingImages(ctx)
	if dangling == nil {
		return
	}
	e.leftoversMu.Lock()
	defer e.leftoversMu.Unlock()
	claims, err := e.readLeftovers()
	if err != nil {
		e.event(id, "warn", "could not read which build left which images, so none is removed: %v", err)
		return
	}
	used := map[string]bool{}
	for img := range dangling {
		if _, old := before[img]; !old || seen.ids[shortID(img)] {
			used[img] = true
		}
	}
	if seen.partial {
		for _, img := range claims[owner] {
			used[img] = true
		}
	}
	remove, next := leftoverPlan(claims, owner, dangling, used, e.now())
	removed := 0
	for _, img := range remove {
		switch err := e.eng.RemoveImage(ctx, img); {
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
	if err := e.writeLeftovers(next); err != nil {
		e.event(id, "warn", "could not record the images this build left: %v", err)
	}
}

// readLeftovers reads the record; an agent without a data directory (a test) keeps it in memory.
func (e *Engine) readLeftovers() (map[string][]string, error) {
	if e.o.DataDir == "" {
		return e.leftovers, nil
	}
	b, err := os.ReadFile(filepath.Join(e.o.DataDir, leftoversFile))
	if errors.Is(err, os.ErrNotExist) {
		return map[string][]string{}, nil
	}
	if err != nil {
		return nil, err
	}
	claims := map[string][]string{}
	return claims, json.Unmarshal(b, &claims)
}

// writeLeftovers replaces the record whole, through a temporary file, so a crash leaves the old one or the new one.
func (e *Engine) writeLeftovers(claims map[string][]string) error {
	if e.o.DataDir == "" {
		e.leftovers = claims
		return nil
	}
	b, err := json.Marshal(claims)
	if err != nil {
		return err
	}
	path := filepath.Join(e.o.DataDir, leftoversFile)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
