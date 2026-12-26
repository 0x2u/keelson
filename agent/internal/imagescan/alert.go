package imagescan

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
)

const (
	// maxLines and maxIDs bound a message: the Images tab lists the rest.
	maxLines = 10
	maxIDs   = 3
	// forgetAfter is how long what was told of a container that runs no more is remembered.
	forgetAfter = 30 * 24 * time.Hour
)

// Alerts is what telling of vulnerabilities needs.
type Alerts struct {
	Emit func(notify.Event)
	// Accepted says the service accepts the vulnerability (run.vulnerabilities.ignore).
	Accepted func(ref model.Ref, id string) bool
}

// told is what was told of one user of images: a deployment changes its image, and most of what is wrong with it stays.
type told struct {
	IDs []string `json:"ids"`
	// SeenAt is when it last ran.
	SeenAt time.Time `json:"seen_at"`
}

// Alert has the critical vulnerabilities that an update fixes told when they are first found in an image that runs: those
// that are something to do, and the same ones as in the machine's health.
func (s *Scanner) Alert(a Alerts) { s.alerts = &a }

func (s *Scanner) toldFile() string { return filepath.Join(s.dir, "told.json") }

// userName is what a user of an image is told by, "" for one that is not told of: the image of a preview is the one under
// review, and goes with it.
func userName(u User) string {
	if !u.Ref.Valid() {
		return u.Container
	}
	if _, preview := model.ParsePreviewEnv(u.Ref.Env); preview {
		return ""
	}
	return u.Ref.String()
}

// tell sends one message with the vulnerabilities found since the last one. What reaches nobody is told again later.
func (s *Scanner) tell() {
	if s.alerts == nil {
		return
	}
	s.mu.Lock()
	images := slices.Collect(maps.Values(s.inUse))
	wait := s.telling || s.now().Before(s.quietUntil)
	s.mu.Unlock()
	if wait {
		return
	}
	slices.SortFunc(images, func(a, b *Report) int { return strings.Compare(a.Image, b.Image) })

	known, err := s.readTold()
	if err != nil {
		s.log.Warn("what was told of the vulnerabilities could not be read: they are told again", "err", err)
	}
	now := s.now().UTC()
	news := map[string][]string{}
	still := map[string][]string{} // what was told of a user and is still so
	seen := map[string]bool{}
	var lines []string
	for _, r := range images {
		if r.ScannedAt.IsZero() {
			// Nothing is known of this image yet: what was told of its users stays.
			for _, u := range r.UsedBy {
				if name := userName(u); name != "" {
					seen[name], still[name] = true, append(still[name], known[name].IDs...)
				}
			}
			continue
		}
		var ids, users []string
		for _, u := range r.UsedBy {
			name := userName(u)
			if name == "" {
				continue
			}
			seen[name] = true
			fresh := false
			for _, f := range r.Findings {
				if f.Severity != Critical || f.Fixed == "" || (u.Ref.Valid() && s.alerts.Accepted(u.Ref, f.ID)) {
					continue
				}
				if slices.Contains(known[name].IDs, f.ID) {
					still[name] = append(still[name], f.ID)
					continue
				}
				fresh = true
				news[name] = append(news[name], f.ID)
				if !slices.Contains(ids, f.ID) {
					ids = append(ids, f.ID)
				}
			}
			if fresh && !slices.Contains(users, name) {
				users = append(users, name)
			}
		}
		if len(ids) > 0 {
			lines = append(lines, line(r.Image, ids, users))
		}
	}

	next := map[string]told{}
	for name, t := range known {
		if !seen[name] && now.Sub(t.SeenAt) < forgetAfter {
			next[name] = t
		}
	}
	for name := range seen {
		t := told{IDs: compact(still[name]), SeenAt: now.Truncate(24 * time.Hour)}
		if len(t.IDs) > 0 {
			next[name] = t
		}
	}
	if !same(known, next) {
		if err := s.writeTold(next); err != nil {
			s.log.Warn("could not remember what was told of the vulnerabilities", "err", err)
		}
	}
	if len(lines) == 0 {
		return
	}

	s.mu.Lock()
	s.telling = true
	s.mu.Unlock()
	title := "Critical vulnerabilities to fix in an image that runs"
	if len(lines) > 1 {
		title = fmt.Sprintf("Critical vulnerabilities to fix in %d images that run", len(lines))
	}
	if more := len(lines) - maxLines; more > 0 {
		lines = append(lines[:maxLines], fmt.Sprintf("and %d more images", more))
	}
	s.alerts.Emit(notify.Event{Type: notify.EventImageVulnerable, Severity: notify.SeverityWarning, Title: title, Message: strings.Join(lines, "\n"), Done: func(delivered bool) {
		if delivered {
			for name, ids := range news {
				next[name] = told{IDs: compact(append(next[name].IDs, ids...)), SeenAt: now.Truncate(24 * time.Hour)}
			}
			if err := s.writeTold(next); err != nil {
				s.log.Warn("could not remember what was told of the vulnerabilities", "err", err)
			}
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.telling = false
		if !delivered {
			s.quietUntil = s.now().Add(retryAfter)
		}
	}})
}

func line(image string, ids, users []string) string {
	list := strings.Join(ids[:min(len(ids), maxIDs)], ", ")
	if more := len(ids) - maxIDs; more > 0 {
		list += fmt.Sprintf(" and %d more", more)
	}
	return fmt.Sprintf("%s: %s (%s)", image, list, strings.Join(users, ", "))
}

func compact(ids []string) []string {
	slices.Sort(ids)
	return slices.Compact(ids)
}

func same(a, b map[string]told) bool {
	return maps.EqualFunc(a, b, func(x, y told) bool { return x.SeenAt.Equal(y.SeenAt) && slices.Equal(x.IDs, y.IDs) })
}

func (s *Scanner) readTold() (map[string]told, error) {
	out := map[string]told{}
	b, err := os.ReadFile(s.toldFile())
	if errors.Is(err, fs.ErrNotExist) {
		return out, nil
	}
	if err == nil {
		err = json.Unmarshal(b, &out)
	}
	if err != nil {
		return map[string]told{}, err
	}
	return out, nil
}

func (s *Scanner) writeTold(m map[string]told) error {
	b, err := json.Marshal(m)
	if err != nil {
		return err
	}
	tmp := s.toldFile() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.toldFile())
}
