// Package imagescan looks for known vulnerabilities in the images that run on this server. It is off until the server file
// says platform.image_scan, and it only reports: nothing it finds stops or changes a service.
//
// The scanner (Trivy) is somebody else's program that is shown everything an image holds, so it is given as little as it can
// work with. It is pinned by digest. It never gets the engine's socket: the agent hands it a copy of the image as a file. And
// it runs twice, never with both the network and an image: first with the network and nothing to read, to download the
// database of vulnerabilities; then without any network, on the image. Both runs are unprivileged, on a read-only root.
package imagescan

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

const (
	// lookEvery is how often the running containers are looked at: a new image is scanned within that time.
	lookEvery = time.Minute
	// retryAfter is when something that failed is tried again.
	retryAfter = time.Hour
	// maxFindings is how many findings of one image are kept, the most severe first; the counts are of all of them.
	maxFindings = 2000
	maxTitle    = 300
)

// Severity of a vulnerability, as its distribution or the NVD rates it.
type Severity string

// The severities, the worst first.
const (
	Critical Severity = "critical"
	High     Severity = "high"
	Medium   Severity = "medium"
	Low      Severity = "low"
	Unknown  Severity = "unknown"
)

// Severities lists them, the worst first.
var Severities = []Severity{Critical, High, Medium, Low, Unknown}

// Finding is one vulnerability of one package of an image.
type Finding struct {
	ID       string   `json:"id"`
	Severity Severity `json:"severity"`
	Package  string   `json:"package"`
	// Installed is the version in the image, Fixed the first one without the vulnerability, empty while there is none.
	Installed string `json:"installed"`
	Fixed     string `json:"fixed,omitempty"`
	Title     string `json:"title,omitempty"`
	// Path is the file the package comes from; empty for a package of the image's distribution.
	Path string `json:"path,omitempty"`
	URL  string `json:"url,omitempty"`
}

// User is a running container of an image; Ref is the service it serves, zero for a container that is none.
type User struct {
	Container string
	Ref       model.Ref
}

// Report is what the last scan of an image found.
type Report struct {
	// ID is the image's own digest, without "sha256:".
	ID string `json:"id"`
	// Image is the name the image is run by.
	Image string `json:"image"`
	// ScannedAt is the last scan that worked, zero before; TriedAt the last one, and Error why it did not work.
	ScannedAt time.Time `json:"scanned_at,omitzero"`
	TriedAt   time.Time `json:"tried_at"`
	Error     string    `json:"error,omitempty"`
	OS        string    `json:"os,omitempty"`
	// Found counts the findings by severity, Fixable those a newer version of the package fixes.
	Found     map[Severity]int `json:"found,omitempty"`
	Fixable   map[Severity]int `json:"fixable,omitempty"`
	Findings  []Finding        `json:"findings,omitempty"`
	Truncated bool             `json:"truncated,omitempty"`

	// UsedBy are the containers that run it now.
	UsedBy []User `json:"-"`
}

// State is what the scanner knows, without the findings themselves.
type State struct {
	Enabled bool
	Every   time.Duration
	// DatabaseAt is when the database of vulnerabilities in use was made; zero before the first one.
	DatabaseAt time.Time
	// Problem is why no image can be scanned at the moment.
	Problem string
	Images  []Report
}

// ErrNotFound is returned for an image that is not in use here.
var ErrNotFound = errors.New("no such image in use")

// Engine is the part of the Docker engine a scan needs.
type Engine interface {
	imageSource
	docker.Runner
	ListContainers(ctx context.Context, all bool) ([]docker.Container, error)
}

// Scanner scans the images in use, each when it is first seen and then every so often.
type Scanner struct {
	eng Engine
	dir string
	// every is how often an image is scanned again; false when scanning is off.
	every func() (time.Duration, bool)
	log   *slog.Logger
	now   func() time.Time
	// free is the room left on the disk of dir.
	free func() (uint64, error)

	mu      sync.Mutex
	inUse   map[string]*Report
	problem string
	// waitUntil is when a scanner that could not be made ready is tried again.
	waitUntil time.Time
}

// New returns a Scanner that keeps what it needs under dir.
func New(eng Engine, dir string, every func() (time.Duration, bool), log *slog.Logger) *Scanner {
	if log == nil {
		log = slog.Default()
	}
	return &Scanner{eng: eng, dir: dir, every: every, log: log, now: time.Now, inUse: map[string]*Report{}, free: func() (uint64, error) {
		var st syscall.Statfs_t
		if err := syscall.Statfs(dir, &st); err != nil {
			return 0, err
		}
		return st.Bavail * uint64(st.Bsize), nil
	}}
}

// Run scans what has to be, until ctx ends.
func (s *Scanner) Run(ctx context.Context) {
	for {
		if err := s.look(ctx); err != nil && ctx.Err() == nil {
			s.log.Warn("could not scan the images in use", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(lookEvery):
		}
	}
}

// State returns what is known of the images in use, by name.
func (s *Scanner) State() State {
	every, on := s.every()
	st := State{Enabled: on, Every: every}
	if !on {
		return st
	}
	st.DatabaseAt = databaseTime(s.cacheDir())
	s.mu.Lock()
	defer s.mu.Unlock()
	st.Problem = s.problem
	for _, r := range s.inUse {
		c := *r
		c.Findings = nil
		st.Images = append(st.Images, c)
	}
	slices.SortFunc(st.Images, func(a, b Report) int { return cmp.Or(cmp.Compare(a.Image, b.Image), cmp.Compare(a.ID, b.ID)) })
	return st
}

// Report returns what the last scan of an image in use found.
func (s *Scanner) Report(id string) (Report, error) {
	if _, on := s.every(); !on {
		return Report{}, ErrNotFound
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.inUse[id]
	if !ok {
		return Report{}, ErrNotFound
	}
	return *r, nil
}

func (s *Scanner) reportsDir() string { return filepath.Join(s.dir, "reports") }
func (s *Scanner) cacheDir() string   { return filepath.Join(s.dir, "cache") }

// look brings the list of the images in use up to date and scans those that are due.
func (s *Scanner) look(ctx context.Context) error {
	every, on := s.every()
	if !on {
		return s.clear()
	}
	list, err := s.eng.ListContainers(ctx, false)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.reportsDir(), 0o700); err != nil {
		return err
	}
	due := s.follow(list, every)
	if len(due) > 0 && !s.now().Before(s.waitUntil) {
		err := s.prepare(ctx)
		if ctx.Err() != nil {
			return nil
		}
		s.setProblem(err)
		if err != nil {
			return err
		}
		for _, r := range due {
			if s.scan(ctx, r); ctx.Err() != nil {
				return nil
			}
		}
	}
	return s.dropUnused()
}

// clear forgets everything once scanning is off: the database alone takes two gigabytes.
func (s *Scanner) clear() error {
	s.mu.Lock()
	s.inUse, s.problem, s.waitUntil = map[string]*Report{}, "", time.Time{}
	s.mu.Unlock()
	return os.RemoveAll(s.dir)
}

func (s *Scanner) setProblem(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.problem, s.waitUntil = "", time.Time{}
	if err != nil {
		s.problem, s.waitUntil = err.Error(), s.now().Add(retryAfter)
	}
}

var imageID = regexp.MustCompile(`^sha256:([0-9a-f]{64})$`)

// InUse says which image a container runs, by its own digest without "sha256:", and for whom. It is false for the throwaway
// containers of steps, which are gone in a moment.
func InUse(c docker.Container) (u User, id string, ok bool) {
	m := imageID.FindStringSubmatch(c.ImageID)
	if m == nil || c.Labels[model.LabelRole] == model.RoleStep {
		return User{}, "", false
	}
	u.Container = c.Name
	if c.Labels[model.LabelManaged] == "true" {
		if ref := (model.Ref{Project: c.Labels[model.LabelProject], Service: c.Labels[model.LabelService], Env: c.Labels[model.LabelEnv]}); ref.Valid() {
			u.Ref = ref
		}
	}
	return u, m[1], true
}

// follow makes inUse the images of the running containers, and returns copies of those to scan now.
func (s *Scanner) follow(list []docker.Container, every time.Duration) []Report {
	now := map[string]*Report{}
	for _, c := range list {
		user, id, ok := InUse(c)
		if !ok {
			continue
		}
		r := now[id]
		if r == nil {
			r = s.known(id)
			r.UsedBy = nil
			now[id] = r
		}
		// An image whose tag has moved on is listed by its digest: the name it was first seen with says more.
		if r.Image == "" || !strings.HasPrefix(c.Image, "sha256:") {
			r.Image = c.Image
		}
		r.UsedBy = append(r.UsedBy, user)
	}
	var due []Report
	for _, r := range now {
		slices.SortFunc(r.UsedBy, func(a, b User) int { return cmp.Compare(a.Container, b.Container) })
		wait := every
		if r.Error != "" {
			wait = min(every, retryAfter)
		}
		if s.now().Sub(r.TriedAt) >= wait {
			due = append(due, *r)
		}
	}
	slices.SortFunc(due, func(a, b Report) int { return cmp.Compare(a.Image, b.Image) })
	s.mu.Lock()
	s.inUse = now
	s.mu.Unlock()
	return due
}

// known is a copy of what is known of an image: in memory, else on disk, else nothing yet.
func (s *Scanner) known(id string) *Report {
	s.mu.Lock()
	r, ok := s.inUse[id]
	s.mu.Unlock()
	if ok {
		c := *r
		return &c
	}
	var kept Report
	if b, err := os.ReadFile(s.reportFile(id)); err == nil && json.Unmarshal(b, &kept) == nil && kept.ID == id {
		return &kept
	}
	return &Report{ID: id}
}

func (s *Scanner) reportFile(id string) string { return filepath.Join(s.reportsDir(), id+".json") }

// scan scans one image and keeps the result. A scan that fails keeps what the last one found, and says why it failed.
func (s *Scanner) scan(ctx context.Context, r Report) {
	found, err := s.scanImage(ctx, "sha256:"+r.ID)
	if ctx.Err() != nil {
		return
	}
	r.TriedAt, r.Error = s.now().UTC(), ""
	if err != nil {
		r.Error = err.Error()
		s.log.Warn("could not scan an image", "image", r.Image, "err", err)
	} else {
		r.ScannedAt, r.OS = r.TriedAt, found.os
		r.keep(found.findings)
		s.log.Info("scanned an image", "image", r.Image, "critical", r.Found[Critical], "high", r.Found[High], "fixable_critical", r.Fixable[Critical])
	}
	s.mu.Lock()
	if _, ok := s.inUse[r.ID]; ok {
		s.inUse[r.ID] = &r
	}
	s.mu.Unlock()
	if err := s.save(r); err != nil {
		s.log.Warn("could not keep the scan of an image", "image", r.Image, "err", err)
	}
}

// keep sorts and counts the findings: the most severe first, those with a fix before those without.
func (r *Report) keep(list []Finding) {
	r.Found, r.Fixable = map[Severity]int{}, map[Severity]int{}
	for _, f := range list {
		r.Found[f.Severity]++
		if f.Fixed != "" {
			r.Fixable[f.Severity]++
		}
	}
	unfixed := func(f Finding) int {
		if f.Fixed == "" {
			return 1
		}
		return 0
	}
	slices.SortFunc(list, func(a, b Finding) int {
		return cmp.Or(cmp.Compare(slices.Index(Severities, a.Severity), slices.Index(Severities, b.Severity)), cmp.Compare(unfixed(a), unfixed(b)),
			cmp.Compare(a.Package, b.Package), cmp.Compare(a.ID, b.ID), cmp.Compare(a.Path, b.Path))
	})
	r.Truncated = len(list) > maxFindings
	r.Findings = list[:min(len(list), maxFindings)]
}

func (s *Scanner) save(r Report) error {
	b, err := json.Marshal(r)
	if err != nil {
		return err
	}
	tmp := s.reportFile(r.ID) + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.reportFile(r.ID))
}

// dropUnused deletes the reports of the images nothing runs any more.
func (s *Scanner) dropUnused() error {
	entries, err := os.ReadDir(s.reportsDir())
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, e := range entries {
		if _, ok := s.inUse[strings.TrimSuffix(e.Name(), ".json")]; ok {
			continue
		}
		if err := os.Remove(filepath.Join(s.reportsDir(), e.Name())); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return nil
}
