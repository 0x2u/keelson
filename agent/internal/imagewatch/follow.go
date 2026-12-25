package imagewatch

import (
	"context"
	"slices"
	"time"
)

// The services that take their updates by themselves (on.image_update) name the images to follow: those are looked at
// whether or not the watch is on, and the images their later tags name are asked for too, since an update is deployed by
// digest.

// Tag is a later tag and the image it names.
type Tag struct {
	Name, Digest string
}

// Offer is what a registry has for a followed image name.
type Offer struct {
	// CheckedAt is the last time it answered. Unlisted says it does not show the image; Error why it did not answer the
	// last time, the rest then being what it said before.
	CheckedAt time.Time
	Unlisted  bool
	Error     string
	// Digest is the image the tag names now.
	Digest string
	// Patch is the latest later tag of the same minor version, Minor of the same major, Major the latest of a later
	// major; empty when there is none.
	Patch, Minor Tag
	Major        string
}

// Offer is what is known of a followed image name; false until its registry has answered about it as a followed one.
func (w *Watcher) Offer(name string) (Offer, bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	a, ok := w.answers[name]
	if !ok || !a.Followed {
		return Offer{}, false
	}
	return Offer{
		CheckedAt: a.CheckedAt, Unlisted: a.Unlisted, Error: a.Error, Digest: a.Digest,
		Patch: Tag{a.Patch, a.PatchDigest}, Minor: Tag{a.Newer, a.NewerDigest}, Major: a.Major,
	}, true
}

// Follow sets what lists the image names to follow. It is called before Run.
func (w *Watcher) Follow(names func(context.Context) []string) { w.followedNames = names }

// digests asks which images the later tags name, one request each.
func (s *session) digests(ctx context.Context, tags ...string) ([]string, error) {
	out := make([]string, len(tags))
	current := s.ref.tag
	defer func() { s.ref.tag = current }()
	for i, t := range tags {
		if t == "" {
			continue
		}
		if j := slices.Index(tags[:i], t); j >= 0 {
			out[i] = out[j]
			continue
		}
		s.ref.tag = t
		d, err := s.digest(ctx)
		if err != nil {
			return nil, err
		}
		out[i] = d
	}
	return out, nil
}
