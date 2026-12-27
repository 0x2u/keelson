// Package imagewatch says which of the images that run on this server have an update: the tag they were pulled by names
// another image now, or a later version has a tag of the same form. It is off until the server file says
// platform.image_updates, except for the images of the services that take their updates by themselves (Follow). It only
// reports: nothing is pulled, and no service is changed here.
package imagewatch

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/imagescan"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
)

const (
	// lookEvery is how often the running containers are looked at: an update that was deployed stops showing within that time.
	lookEvery = time.Minute
	// retryAfter is when a registry that did not answer is asked again.
	retryAfter = time.Hour
	// tellAgainAfter is the least time between two notifications about the same image: some are rebuilt every other day.
	tellAgainAfter = 7 * 24 * time.Hour
	// forgetAfter is when what is known of an image nothing runs any more is dropped.
	forgetAfter = 30 * 24 * time.Hour
	// listed is how many images a notification names.
	listed = 10
)

// answer is what the registry said of an image name, kept across restarts.
type answer struct {
	// CheckedAt is the last time it answered, zero before; TriedAt the last time it was asked, and Error why it did not answer.
	CheckedAt time.Time `json:"checked_at,omitzero"`
	TriedAt   time.Time `json:"tried_at"`
	Error     string    `json:"error,omitempty"`
	// Unlisted says the registry does not show the image: it was built here, or its registry asks for a login.
	Unlisted bool `json:"unlisted,omitempty"`
	// Digest is the image the tag names now. Newer is the latest tag of the same major version, Major of a later one.
	Digest string `json:"digest,omitempty"`
	Newer  string `json:"newer,omitempty"`
	Major  string `json:"major,omitempty"`
	// Followed says the name was asked about for a service that takes its updates: the digests of the later tags are then
	// known, with Patch the latest of the same minor version.
	Followed    bool   `json:"followed,omitempty"`
	Patch       string `json:"patch,omitempty"`
	PatchDigest string `json:"patch_digest,omitempty"`
	NewerDigest string `json:"newer_digest,omitempty"`
	// Told is the update last notified, and ToldAt when.
	Told   string    `json:"told,omitempty"`
	ToldAt time.Time `json:"told_at,omitzero"`
}

// Image is an image in use and the updates it has.
type Image struct {
	// ID is the image's own digest, without "sha256:". Name is what its containers were created with.
	ID     string
	Name   string
	UsedBy []imagescan.User
	// Pinned says the name has a digest, so that no update can move it; Unlisted that the registry does not show it.
	Pinned, Unlisted bool
	CheckedAt        time.Time
	Error            string
	// Rebuilt says its tag names another image now; Newer and Major are later tags, empty when there is none.
	Rebuilt      bool
	Newer, Major string
}

// Outdated says the image has an update that should not break what uses it: a rebuild, or a version of the same major.
func (i Image) Outdated() bool { return i.Rebuilt || i.Newer != "" }

// State is what the watch knows.
type State struct {
	Enabled bool
	Every   time.Duration
	Images  []Image
}

// Engine is the part of the Docker engine the watch reads.
type Engine interface {
	ListContainers(ctx context.Context, all bool) ([]docker.Container, error)
	Inspect(ctx context.Context, id string) (*docker.Detail, error)
	ImageRepoDigests(ctx context.Context, id string) ([]string, error)
}

// Watcher asks the registries of the images in use what they have now.
type Watcher struct {
	eng   Engine
	creds Credentials
	hc    *http.Client
	file  string
	// every is how often a registry is asked again; false when the watch is off.
	every func() (time.Duration, bool)
	emit  func(notify.Event)
	log   *slog.Logger
	now   func() time.Time

	// seen are the images of the containers of the last look, by container.
	seen map[string]image
	// followedNames lists the image names of the services that take their updates, nil for none (see Follow).
	followedNames func(context.Context) []string

	mu      sync.Mutex
	inUse   []image
	follows []string          // the followed names of the last look
	answers map[string]answer // nil until the file is read
	// quietUntil is when an update that reached nobody is told again; unsaved says the answers are not what the file has.
	quietUntil time.Time
	unsaved    bool
}

// image is an image in use as the engine knows it: digests are those a registry knows it by.
type image struct {
	id, name string
	digests  []string
	usedBy   []imagescan.User
	// since is when its latest container was made.
	since time.Time
}

// New returns a Watcher that keeps what it learns in file.
func New(eng Engine, creds Credentials, file string, every func() (time.Duration, bool), emit func(notify.Event), log *slog.Logger) *Watcher {
	if log == nil {
		log = slog.Default()
	}
	return &Watcher{eng: eng, creds: creds, hc: newClient(), file: file, every: every, emit: emit, log: log, now: time.Now}
}

// Run looks for updates until ctx ends.
func (w *Watcher) Run(ctx context.Context) {
	for {
		if err := w.look(ctx); err != nil && ctx.Err() == nil {
			w.log.Warn("could not look for updates of the images in use", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(lookEvery):
		}
	}
}

// State returns what is known of the images in use, by name.
func (w *Watcher) State() State {
	every, on := w.every()
	st := State{Enabled: on, Every: every}
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, im := range w.inUse {
		if on || slices.Contains(w.follows, im.name) {
			st.Images = append(st.Images, w.view(im))
		}
	}
	return st
}

// view joins an image with what its registry said. The caller holds the lock.
func (w *Watcher) view(im image) Image {
	out := Image{ID: im.id, Name: im.name, UsedBy: im.usedBy}
	if _, ok := parseReference(im.name); !ok {
		out.Pinned = true
		return out
	}
	a := w.answers[im.name]
	out.Unlisted, out.CheckedAt, out.Error, out.Newer, out.Major = a.Unlisted, a.CheckedAt, a.Error, a.Newer, a.Major
	// An engine that keeps images as the registry does names them by that same digest.
	out.Rebuilt = a.Digest != "" && a.Digest != "sha256:"+im.id && !slices.Contains(im.digests, a.Digest)
	return out
}

// look brings the list of the images in use up to date, asks the registries that are due, and tells of what is new.
func (w *Watcher) look(ctx context.Context) error {
	every, on := w.every()
	var follows []string
	if w.followedNames != nil {
		follows = w.followedNames(ctx)
	}
	if !on {
		every = model.DefaultImageUpdatesEvery
	}
	if !on && len(follows) == 0 {
		w.mu.Lock()
		w.inUse, w.follows, w.answers = nil, nil, nil
		w.mu.Unlock()
		if err := os.Remove(w.file); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	list, err := w.eng.ListContainers(ctx, false)
	if err != nil {
		return err
	}
	images, err := w.follow(ctx, list)
	if err != nil {
		return err
	}
	w.mu.Lock()
	if w.answers == nil {
		w.answers = w.load()
	}
	w.inUse, w.follows = images, follows
	due := w.due(every, on)
	w.mu.Unlock()

	for _, name := range due {
		a, err := w.ask(ctx, name)
		if ctx.Err() != nil {
			return nil
		}
		if err != nil {
			w.log.Warn("could not look for an update of an image", "image", name, "err", err)
		}
		w.mu.Lock()
		w.answers[name], w.unsaved = a, true
		w.mu.Unlock()
	}
	if on {
		w.tell()
	}
	return w.save()
}

// follow lists the images of the running containers by name. What the engine says of a container and of its image does not
// change while they are there, so it is asked once.
func (w *Watcher) follow(ctx context.Context, list []docker.Container) ([]image, error) {
	seen := make(map[string]image, len(list))
	var out []image
	for _, c := range list {
		user, id, ok := imagescan.InUse(c)
		if !ok {
			continue
		}
		im, known := w.seen[c.ID]
		if !known {
			var err error
			if im, err = w.identify(ctx, c, id); docker.IsNotFound(err) {
				continue // gone since it was listed
			} else if err != nil {
				return nil, err
			}
		}
		seen[c.ID] = im
		i := slices.IndexFunc(out, func(o image) bool { return o.id == id && o.name == im.name })
		if i < 0 {
			i = len(out)
			out = append(out, im)
		}
		out[i].usedBy = append(out[i].usedBy, user)
		if made := time.Unix(c.Created, 0); made.After(out[i].since) {
			out[i].since = made
		}
	}
	w.seen = seen
	for _, im := range out {
		slices.SortFunc(im.usedBy, func(a, b imagescan.User) int { return cmp.Compare(a.Container, b.Container) })
	}
	slices.SortFunc(out, func(a, b image) int { return cmp.Or(cmp.Compare(a.name, b.name), cmp.Compare(a.id, b.id)) })
	return out, nil
}

// identify finds the name and the digests of the image a container runs. A container the agent made from "name:tag@digest"
// (an update it deployed, a rollback to the image that served) still follows its tag.
func (w *Watcher) identify(ctx context.Context, c docker.Container, id string) (image, error) {
	im := image{id: id, name: c.Image}
	// The list names an image whose tag has moved on by its digest: only the container still knows the tag.
	if strings.HasPrefix(im.name, "sha256:") {
		det, err := w.eng.Inspect(ctx, c.ID)
		if err != nil {
			return im, err
		}
		im.name = det.Image
	}
	if name, _, pinned := strings.Cut(im.name, "@"); pinned && c.Labels[model.LabelManaged] == "true" && strings.LastIndex(name, ":") > strings.LastIndex(name, "/") {
		im.name = name
	}
	refs, err := w.eng.ImageRepoDigests(ctx, "sha256:"+id)
	if err != nil && !docker.IsNotFound(err) {
		return im, err
	}
	for _, r := range refs {
		if _, d, ok := strings.Cut(r, "@"); ok {
			im.digests = append(im.digests, d)
		}
	}
	return im, nil
}

// due lists the names to ask about now: the followed ones, and with all those of the images in use. A name that became
// followed is asked at once, and so is that of a container made since with an image the registry did not name: what is kept is
// older than that image. The caller holds the lock.
func (w *Watcher) due(every time.Duration, all bool) []string {
	names := slices.Clone(w.follows)
	if all {
		for _, im := range w.inUse {
			names = append(names, im.name)
		}
	}
	var out []string
	for _, name := range names {
		if _, ok := parseReference(name); !ok || slices.Contains(out, name) {
			continue
		}
		a, wait := w.answers[name], every
		if a.Error != "" {
			wait = min(every, retryAfter)
		}
		unasked := !a.Followed && a.Error == "" && slices.Contains(w.follows, name)
		older := slices.ContainsFunc(w.inUse, func(im image) bool { return im.name == name && a.TriedAt.Before(im.since) && w.view(im).Rebuilt })
		if unasked || older || w.now().Sub(a.TriedAt) >= wait {
			out = append(out, name)
		}
	}
	return out
}

// ask asks the registry about a name. When it does not answer, what it said before is kept with the reason.
func (w *Watcher) ask(ctx context.Context, name string) (answer, error) {
	ctx, cancel := context.WithTimeout(ctx, askTimeout)
	defer cancel()
	w.mu.Lock()
	a, followed := w.answers[name], slices.Contains(w.follows, name)
	w.mu.Unlock()
	a.TriedAt, a.Error = w.now().UTC(), ""
	ref, _ := parseReference(name)
	s := &session{hc: w.hc, creds: w.creds, ref: ref}
	digest, err := s.digest(ctx)
	var patch, newer, major string
	if _, ok := parseVersion(ref.tag); ok && err == nil {
		var tags []string
		if tags, err = s.tags(ctx); err == nil {
			newer, major = newerTags(ref.tag, tags)
			patch = patchTag(ref.tag, tags)
		}
	}
	unlisted := errors.Is(err, errUnlisted)
	later := make([]string, 2)
	if followed && err == nil {
		later, err = s.digests(ctx, patch, newer)
	}
	a.Unlisted = unlisted
	switch {
	case unlisted:
		digest, patch, newer, major, later, err = "", "", "", "", make([]string, 2), nil
	case err != nil:
		a.Error = err.Error()
		return a, err
	}
	a.CheckedAt, a.Digest, a.Newer, a.Major = a.TriedAt, digest, newer, major
	a.Followed, a.Patch, a.PatchDigest, a.NewerDigest = followed, "", "", ""
	if followed {
		a.Patch, a.PatchDigest, a.NewerDigest = patch, later[0], later[1]
	}
	return a, nil
}

// tell notifies of the updates that were not notified yet, all in one message. When it reaches nobody (no channel yet, or one
// that is down), they are told again later.
func (w *Watcher) tell() {
	w.mu.Lock()
	if w.now().Before(w.quietUntil) {
		w.mu.Unlock()
		return
	}
	var lines []string
	before := map[string]answer{}
	for _, im := range w.inUse {
		v := w.view(im)
		if !v.Outdated() {
			continue
		}
		a := w.answers[im.name]
		what := cmp.Or(a.Newer, a.Digest)
		if a.Told == what || w.now().Sub(a.ToldAt) < tellAgainAfter {
			continue
		}
		before[im.name] = a
		a.Told, a.ToldAt = what, w.now().UTC()
		w.answers[im.name], w.unsaved = a, true
		lines = append(lines, line(v))
	}
	w.mu.Unlock()
	if len(lines) == 0 {
		return
	}
	title := "An image has an update"
	if len(lines) > 1 {
		title = fmt.Sprintf("%d images have an update", len(lines))
	}
	if more := len(lines) - listed; more > 0 {
		lines = append(lines[:listed], fmt.Sprintf("and %d more", more))
	}
	w.emit(notify.Event{Type: notify.EventImageOutdated, Severity: notify.SeverityInfo, Title: title, Message: strings.Join(lines, "\n"), Done: func(delivered bool) {
		if !delivered {
			w.untell(before)
		}
	}})
}

// untell forgets that the updates of these images were told.
func (w *Watcher) untell(before map[string]answer) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.quietUntil = w.now().Add(retryAfter)
	for name, b := range before {
		if a, ok := w.answers[name]; ok {
			a.Told, a.ToldAt = b.Told, b.ToldAt
			w.answers[name], w.unsaved = a, true
		}
	}
}

func line(v Image) string {
	var users []string
	for _, u := range v.UsedBy {
		if u.Ref.Valid() {
			users = append(users, u.Ref.String())
		} else {
			users = append(users, u.Container)
		}
	}
	what := "was rebuilt"
	if v.Newer != "" {
		what = "is followed by " + v.Newer
	}
	return fmt.Sprintf("%s %s (%s)", v.Name, what, strings.Join(slices.Compact(users), ", "))
}

// load reads what was learnt before a restart. A file that cannot be read only means asking again.
func (w *Watcher) load() map[string]answer {
	out := map[string]answer{}
	b, err := os.ReadFile(w.file)
	if err == nil {
		err = json.Unmarshal(b, &out)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		w.log.Warn("what is known of the updates of images could not be read", "err", err)
		return map[string]answer{}
	}
	return out
}

func (w *Watcher) save() error {
	w.mu.Lock()
	if !w.unsaved {
		w.mu.Unlock()
		return nil
	}
	w.unsaved = false
	for name, a := range w.answers {
		if w.now().Sub(a.TriedAt) > forgetAfter {
			delete(w.answers, name)
		}
	}
	b, err := json.Marshal(w.answers)
	w.mu.Unlock()
	if err != nil {
		return err
	}
	tmp := w.file + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, w.file)
}

// Has asks the registry whether it still has an image, named by a tag or a digest. It pulls nothing.
func (w *Watcher) Has(ctx context.Context, name string) error {
	ctx, cancel := context.WithTimeout(ctx, askTimeout)
	defer cancel()
	repo, digest, pinned := strings.Cut(name, "@")
	ref, ok := parseReference(repo)
	if !ok {
		return errors.New("this is not the name of an image in a registry")
	}
	if pinned {
		ref.tag = digest
	}
	_, err := (&session{hc: w.hc, creds: w.creds, ref: ref}).digest(ctx)
	return err
}
