package imagescan

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
)

const report = `{"Metadata":{"OS":{"Family":"alpine","Name":"3.23.4"}},"Results":[
 {"Target":"/work/image.tar (alpine 3.23.4)","Class":"os-pkgs","Vulnerabilities":[
  {"VulnerabilityID":"CVE-2","PkgName":"zlib","InstalledVersion":"1.0","FixedVersion":"1.1","Severity":"HIGH","Title":"overflow"},
  {"VulnerabilityID":"CVE-1","PkgName":"openssl","InstalledVersion":"3.0","Severity":"CRITICAL"},
  {"VulnerabilityID":"CVE-3","PkgName":"openssl","InstalledVersion":"3.0","FixedVersion":"3.1","Severity":"CRITICAL"},
  {"VulnerabilityID":"CVE-3","PkgName":"openssl","InstalledVersion":"3.0","FixedVersion":"3.1","Severity":"CRITICAL"}]},
 {"Target":"usr/local/bin/gosu","Class":"lang-pkgs","Vulnerabilities":[{"VulnerabilityID":"CVE-4","PkgName":"stdlib","InstalledVersion":"1.18","Severity":"NEGLIGIBLE"}]},
 {"Target":"clean"}]}`

// fakeEngine plays the engine and, when a container starts, the scanner.
type fakeEngine struct {
	list     []docker.Container
	present  bool // the scanner's image is here
	pullErr  error
	fail     string // what the scanner says when it fails
	size     int
	offline  error     // why the database cannot be downloaded
	database time.Time // when the database that is downloaded was made
	// hold, when set, keeps a scan running until its context ends; holding is closed when it starts.
	hold, holding chan struct{}

	pulled []string
	specs  []docker.ContainerSpec
	images []string
}

func (f *fakeEngine) ListContainers(context.Context, bool) ([]docker.Container, error) {
	return f.list, nil
}
func (f *fakeEngine) ImageRepoDigests(context.Context, string) ([]string, error) {
	if !f.present {
		return nil, &docker.Error{Status: 404}
	}
	return nil, nil
}
func (f *fakeEngine) Pull(_ context.Context, repo, ref, _ string, _ func(string)) error {
	f.pulled = append(f.pulled, repo+" "+ref)
	f.present = f.pullErr == nil
	return f.pullErr
}
func (f *fakeEngine) SaveImage(_ context.Context, ref string) (io.ReadCloser, error) {
	f.images = append(f.images, ref)
	return io.NopCloser(strings.NewReader(strings.Repeat("x", max(f.size, 1)))), nil
}
func (f *fakeEngine) Create(_ context.Context, s docker.ContainerSpec) (string, error) {
	f.specs = append(f.specs, s)
	return s.Name, nil
}
func (f *fakeEngine) Start(context.Context, string) error {
	s := f.specs[len(f.specs)-1]
	if slices.Contains(s.Cmd, "--download-db-only") {
		if f.offline != nil {
			return f.offline
		}
		made := f.database
		if made.IsZero() {
			made = time.Date(2026, 12, 24, 19, 11, 3, 0, time.UTC)
		}
		db := filepath.Join(strings.TrimSuffix(s.Binds[0], ":/cache"), "db")
		if err := os.MkdirAll(db, 0o700); err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(db, "metadata.json"), []byte(`{"UpdatedAt":"`+made.Format(time.RFC3339)+`"}`), 0o600)
	}
	if f.fail != "" {
		return nil
	}
	return os.WriteFile(filepath.Join(strings.TrimSuffix(s.Binds[1], ":/work"), "report.json"), []byte(report), 0o600)
}
func (f *fakeEngine) Wait(ctx context.Context, _ string) (int, error) {
	if f.hold != nil && !slices.Contains(f.specs[len(f.specs)-1].Cmd, "--download-db-only") {
		close(f.holding)
		select {
		case <-f.hold:
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	}
	if f.fail != "" && !slices.Contains(f.specs[len(f.specs)-1].Cmd, "--download-db-only") {
		return 1, nil
	}
	return 0, nil
}
func (f *fakeEngine) Logs(_ context.Context, _ string, _ docker.LogOptions, fn func(docker.LogLine) error) error {
	return fn(docker.LogLine{Line: "2026-12-24T21:10:10Z\tFATAL\tFatal error\t" + f.fail})
}
func (f *fakeEngine) RemoveThrowaway(context.Context, string) error { return nil }

var (
	idA = strings.Repeat("a", 64)
	idB = strings.Repeat("b", 64)
	web = model.Ref{Project: "shop", Service: "web", Env: "production"}
)

type clock struct{ at time.Time }

func setup(t *testing.T) (*Scanner, *fakeEngine, *clock) {
	t.Helper()
	eng := &fakeEngine{list: []docker.Container{
		{Name: "shop-web-2", Image: "web:v2", ImageID: "sha256:" + idA, Labels: web.Labels(model.RoleService)},
		{Name: "caddy", Image: "caddy:2", ImageID: "sha256:" + idB},
		{Name: "shop-web-step", Image: "alpine:3", ImageID: "sha256:" + strings.Repeat("c", 64), Labels: web.Labels(model.RoleStep)},
	}}
	c := &clock{at: time.Date(2026, 12, 24, 22, 0, 0, 0, time.UTC)}
	s := New(eng, filepath.Join(t.TempDir(), "image-scan"), func() (time.Duration, bool) { return 24 * time.Hour, true }, func() bool { return false }, nil)
	s.now = func() time.Time { return c.at }
	s.free = func() (uint64, error) { return 100 << 30, nil }
	return s, eng, c
}

func look(t *testing.T, s *Scanner) {
	t.Helper()
	if err := s.look(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestImagesInUseAreScannedOnceThenOnSchedule(t *testing.T) {
	s, eng, c := setup(t)
	look(t, s)
	if want := []string{"sha256:" + idB, "sha256:" + idA}; !slices.Equal(eng.images, want) {
		t.Fatalf("scanned %v, want %v", eng.images, want)
	}
	st := s.State()
	if len(st.Images) != 2 || st.Problem != "" || st.DatabaseAt.IsZero() {
		t.Fatalf("%+v", st)
	}
	im := st.Images[1]
	if im.Image != "web:v2" || im.OS != "alpine 3.23.4" || len(im.UsedBy) != 1 || im.UsedBy[0].Ref != web || im.Findings != nil {
		t.Errorf("%+v", im)
	}
	if im.Found[Critical] != 2 || im.Fixable[Critical] != 1 || im.Found[High] != 1 || im.Found[Unknown] != 1 {
		t.Errorf("found %v, fixable %v", im.Found, im.Fixable)
	}
	r, err := s.Report(idA)
	if err != nil {
		t.Fatal(err)
	}
	var order []string
	for _, f := range r.Findings {
		order = append(order, f.ID)
	}
	if !slices.Equal(order, []string{"CVE-3", "CVE-1", "CVE-2", "CVE-4"}) {
		t.Errorf("order %v", order)
	}
	if r.Findings[0].Path != "" || r.Findings[3].Path != "usr/local/bin/gosu" {
		t.Errorf("paths %+v", r.Findings)
	}

	c.at = c.at.Add(23 * time.Hour)
	look(t, s)
	if len(eng.images) != 2 {
		t.Errorf("scanned again too early: %v", eng.images)
	}
	c.at = c.at.Add(time.Hour)
	look(t, s)
	if len(eng.images) != 4 {
		t.Errorf("not scanned again after a day: %v", eng.images)
	}
}

func TestTheScannerNeverHasTheNetworkAndAnImage(t *testing.T) {
	s, eng, _ := setup(t)
	look(t, s)
	if !slices.Equal(eng.pulled, []string{scannerRepo + " " + scannerDigest}) {
		t.Errorf("pulled %v", eng.pulled)
	}
	if len(eng.specs) != 3 {
		t.Fatalf("%d runs", len(eng.specs))
	}
	for i, spec := range eng.specs {
		image := slices.ContainsFunc(spec.Binds, func(b string) bool { return strings.HasSuffix(b, ":/work") })
		if image == (spec.NetworkMode != "none") {
			t.Errorf("run %d: network %q with %v", i, spec.NetworkMode, spec.Binds)
		}
		if image && !slices.Contains(spec.Binds, s.cacheDir()+":/cache:ro") {
			t.Errorf("run %d can write the database: %v", i, spec.Binds)
		}
		if !spec.ReadOnly || !slices.Equal(spec.CapDrop, []string{"ALL"}) || spec.Memory == 0 || spec.Image != scannerRepo+"@"+scannerDigest {
			t.Errorf("run %d: %+v", i, spec)
		}
		if strings.Contains(strings.Join(spec.Binds, " "), "docker.sock") {
			t.Errorf("run %d has the engine's socket", i)
		}
	}
	if _, err := os.Stat(filepath.Join(s.dir, "work")); !os.IsNotExist(err) {
		t.Errorf("the copy of the image stays: %v", err)
	}
}

func TestReportsSurviveARestartAndLeaveWithTheImage(t *testing.T) {
	s, eng, c := setup(t)
	look(t, s)
	again := New(eng, s.dir, s.every, s.gated, nil)
	again.now, again.free = func() time.Time { return c.at.Add(time.Hour) }, s.free
	eng.list = eng.list[:1]
	look(t, again)
	if len(eng.images) != 2 {
		t.Errorf("scanned again after a restart: %v", eng.images)
	}
	if r, err := again.Report(idA); err != nil || len(r.Findings) != 4 {
		t.Errorf("%+v, %v", r, err)
	}
	if _, err := again.Report(idB); !errors.Is(err, ErrNotFound) {
		t.Errorf("an image nothing runs: %v", err)
	}
	if _, err := os.Stat(s.reportFile(idB)); !os.IsNotExist(err) {
		t.Errorf("its report stays: %v", err)
	}
}

func TestAFailedScanKeepsTheLastFindingsAndIsTriedAgainInAnHour(t *testing.T) {
	s, eng, c := setup(t)
	eng.list = eng.list[:1]
	look(t, s)
	c.at, eng.fail = c.at.Add(24*time.Hour), "unsupported image"
	look(t, s)
	r, err := s.Report(idA)
	if err != nil || !strings.Contains(r.Error, "unsupported image") || strings.Contains(r.Error, "FATAL") || len(r.Findings) != 4 {
		t.Fatalf("%+v, %v", r, err)
	}
	n := len(eng.images)
	c.at, eng.fail = c.at.Add(time.Hour), ""
	look(t, s)
	if r, _ := s.Report(idA); len(eng.images) != n+1 || r.Error != "" || !r.ScannedAt.Equal(c.at) {
		t.Errorf("not tried again: %+v", r)
	}
}

func TestAScannerThatCannotBeFetchedIsSaidAndTriedLater(t *testing.T) {
	s, eng, c := setup(t)
	eng.pullErr = errors.New("no route to host")
	if err := s.look(context.Background()); err == nil {
		t.Fatal("no error")
	}
	if st := s.State(); !strings.Contains(st.Problem, "no route to host") || len(st.Images) != 2 || !st.Images[0].ScannedAt.IsZero() {
		t.Errorf("%+v", st)
	}
	look(t, s) // not due before an hour
	if len(eng.pulled) != 1 {
		t.Errorf("pulled %d times", len(eng.pulled))
	}
	eng.pullErr, c.at = nil, c.at.Add(time.Hour)
	look(t, s)
	if st := s.State(); st.Problem != "" || st.Images[0].ScannedAt.IsZero() {
		t.Errorf("%+v", st)
	}
}

func TestAShortDiskStopsTheScan(t *testing.T) {
	s, eng, _ := setup(t)
	s.free = func() (uint64, error) { return 4 << 30, nil }
	if err := s.look(context.Background()); err == nil || !strings.Contains(s.State().Problem, "free disk") {
		t.Errorf("%v, %+v", err, s.State())
	}
	if len(eng.specs) != 0 {
		t.Errorf("ran %v", eng.specs)
	}
	s.free = func() (uint64, error) { return roomLeft + 10, nil }
	eng.size = 6
	if err := s.copyImage(context.Background(), "sha256:"+idA, filepath.Join(t.TempDir(), "image.tar")); err == nil {
		t.Error("an image larger than the room was copied")
	}
	eng.size = 5
	if err := s.copyImage(context.Background(), "sha256:"+idA, filepath.Join(t.TempDir(), "image.tar")); err != nil {
		t.Error(err)
	}
}

func TestTurningItOffForgetsEverything(t *testing.T) {
	s, _, _ := setup(t)
	look(t, s)
	s.every = func() (time.Duration, bool) { return 0, false }
	look(t, s)
	if st := s.State(); st.Enabled || len(st.Images) != 0 {
		t.Errorf("%+v", st)
	}
	if _, err := os.Stat(s.dir); !os.IsNotExist(err) {
		t.Errorf("the files stay: %v", err)
	}
}

// gate sets s up as on a server where only a gated service scans.
func gate(s *Scanner) {
	s.every = func() (time.Duration, bool) { return 0, false }
	s.gated = func() bool { return true }
}

func check(t *testing.T, s *Scanner, id string) Report {
	t.Helper()
	r, err := s.Check(context.Background(), "sha256:"+id, "web:v3")
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestADeploymentScansWithTheScanOffAndTheNextOneReusesIt(t *testing.T) {
	s, eng, c := setup(t)
	gate(s)
	if r := check(t, s, idA); len(r.Findings) != 4 || r.DatabaseAt.IsZero() || len(eng.images) != 1 {
		t.Fatalf("%+v after %v", r, eng.images)
	}
	look(t, s) // the image runs nowhere and the scan is off: what was found stays for the next deployment
	c.at = c.at.Add(20 * time.Hour)
	if r := check(t, s, idA); len(r.Findings) != 4 || len(eng.images) != 1 {
		t.Fatalf("scanned again: %v", eng.images)
	}
	// The database is past the scan period, and it is updated: the answer may differ.
	c.at = c.at.Add(5 * time.Hour)
	eng.database = c.at
	check(t, s, idA)
	if len(eng.images) != 2 {
		t.Fatalf("not scanned with the newer database: %v", eng.images)
	}
}

func TestADatabaseThatCannotBeUpdated(t *testing.T) {
	s, eng, c := setup(t)
	gate(s)
	check(t, s, idA)
	eng.offline = errors.New("no route to host")

	c.at = c.at.Add(48 * time.Hour)
	if r := check(t, s, idA); len(r.Findings) != 4 || len(eng.images) != 1 {
		t.Errorf("the same database was run again: %v", eng.images)
	}
	check(t, s, idB) // another image is judged with the database at hand
	c.at = c.at.Add(6 * 24 * time.Hour)
	if _, err := s.Check(context.Background(), "sha256:"+idB, "web:v3"); err == nil || !strings.Contains(err.Error(), "could not be updated") {
		t.Errorf("a week-old database judged: %v", err)
	}
}

func TestADeploymentScanThatCannotBeMadeSaysWhy(t *testing.T) {
	s, eng, _ := setup(t)
	gate(s)
	eng.offline = errors.New("no route to host")
	if _, err := s.Check(context.Background(), "sha256:"+idA, "web:v3"); err == nil || !strings.Contains(err.Error(), "database of vulnerabilities") {
		t.Errorf("with no database: %v", err)
	}
	eng.offline, eng.fail = nil, "unsupported image"
	if _, err := s.Check(context.Background(), "sha256:"+idA, "web:v3"); err == nil || !strings.Contains(err.Error(), "unsupported image") {
		t.Errorf("a scanner that failed: %v", err)
	}
	// A failure is no answer to keep: the next deployment tries at once.
	eng.fail = ""
	if r := check(t, s, idA); len(r.Findings) != 4 {
		t.Errorf("%+v", r)
	}
}

func TestOneScanAtATimeAndAWaitThatCanBeCancelled(t *testing.T) {
	s, eng, _ := setup(t)
	gate(s)
	eng.hold = make(chan struct{})
	eng.holding = make(chan struct{})
	ctx, cancel := context.WithCancel(context.Background())
	first := make(chan error, 1)
	go func() {
		_, err := s.Check(ctx, "sha256:"+idA, "web:v2")
		first <- err
	}()
	<-eng.holding
	wctx, stop := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer stop()
	if _, err := s.Check(wctx, "sha256:"+idB, "caddy:2"); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("the second scan did not wait for its turn: %v", err)
	}
	cancel()
	if err := <-first; !errors.Is(err, context.Canceled) {
		t.Errorf("the scan under way: %v", err)
	}
	// The turn is free again, and the cancelled scan kept nothing.
	eng.hold = nil
	if r := check(t, s, idA); len(r.Findings) != 4 {
		t.Errorf("%+v", r)
	}
}

func TestWithoutAGateNothingStaysOnceTheScanIsOff(t *testing.T) {
	s, _, c := setup(t)
	gate(s)
	check(t, s, idA)
	c.at = c.at.Add(25 * time.Hour)
	look(t, s)
	if _, err := os.Stat(s.reportFile(idA)); !os.IsNotExist(err) {
		t.Errorf("an old report of an image nothing runs stays: %v", err)
	}
	s.gated = func() bool { return false }
	look(t, s)
	if _, err := os.Stat(s.dir); !os.IsNotExist(err) {
		t.Errorf("the files stay: %v", err)
	}
}

func TestACriticalVulnerabilityToFixIsToldOnce(t *testing.T) {
	s, eng, c := setup(t)
	var sent []notify.Event
	reaches, accepts := true, false
	s.Alert(Alerts{
		Emit:     func(e notify.Event) { sent = append(sent, e); e.Done(reaches) },
		Accepted: func(ref model.Ref, id string) bool { return accepts && ref == web && id == "CVE-3" },
	})
	next := func(d time.Duration) int {
		t.Helper()
		before := len(sent)
		c.at = c.at.Add(d)
		look(t, s)
		return len(sent) - before
	}

	reaches = false
	if n := next(0); n != 1 {
		t.Fatalf("the first scan: %d messages", n)
	}
	// Both images in one message, and only what is critical and has a fix.
	if want := "caddy:2: CVE-3 (caddy)\nweb:v2: CVE-3 (shop/web@production)"; sent[0].Message != want || sent[0].Type != notify.EventImageVulnerable {
		t.Fatalf("told %q", sent[0].Message)
	}
	// It reached nobody: again after an hour, not at every look.
	reaches = true
	if n := next(time.Minute); n != 0 {
		t.Errorf("told again after a minute: %d", n)
	}
	if n := next(time.Hour); n != 1 {
		t.Errorf("not told again after an hour: %d", n)
	}
	// A new image of the service still has it, and so does the scan of the next day.
	eng.list[0].ImageID = "sha256:" + strings.Repeat("d", 64)
	if n := next(time.Minute) + next(25*time.Hour); n != 0 {
		t.Errorf("the same vulnerability was told again: %v", sent[2:])
	}
	// Another service with the image, and a preview, which is not told of.
	api := model.Ref{Project: "shop", Service: "api", Env: "production"}
	eng.list = append(eng.list,
		docker.Container{Name: "shop-api-1", Image: "web:v2", ImageID: eng.list[0].ImageID, Labels: api.Labels(model.RoleService)},
		docker.Container{Name: "shop-web-pr", Image: "web:pr", ImageID: "sha256:" + strings.Repeat("e", 64), Labels: model.Ref{Project: "shop", Service: "web", Env: "pr-7"}.Labels(model.RoleService)})
	if n := next(time.Minute); n != 1 || sent[len(sent)-1].Message != "web:v2: CVE-3 (shop/api@production)" {
		t.Errorf("the new service: %d, %q", n, sent[len(sent)-1].Message)
	}
	// Accepted, then not any more: it counts as new.
	accepts = true
	if n := next(time.Minute); n != 0 {
		t.Errorf("accepting tells: %d", n)
	}
	accepts = false
	if n := next(time.Minute); n != 1 {
		t.Errorf("an acceptance that ended: %d", n)
	}
}
