package deploy

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/steps"
	"github.com/0x2u/keelson/agent/internal/store"
)

var (
	watchedSite = model.Of("pub", "site", model.EnvProduction)
	watchedRel  = model.Of("pub", "releases", model.EnvProduction)
)

// watchRig is an engine over a project whose static and files services publish a source directory on change, with real
// workspaces and a clock the test moves.
type watchRig struct {
	*rig
	src  string
	mu   sync.Mutex
	at   time.Time
	seen map[model.Ref]*watched
}

func newWatchRig(t *testing.T) *watchRig {
	src := t.TempDir()
	r := newRig(t, fmt.Sprintf(`schema: 2
project: pub
source: {dir: %s}
environments:
  production: {server: node-a}
services:
  site: {kind: static, from: ["site/**"], serve: {index: index.html}, on: {watch: true}}
  releases: {kind: files, publish: [{target: local, from: ["dist/*.xpi"]}], on: {watch: true}}
  manual: {kind: static, from: ["site/**"]}
`, src))
	r.e.o.Workspaces = steps.NewWorkspaces(t.TempDir())
	w := &watchRig{rig: r, src: src, at: time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC), seen: map[model.Ref]*watched{}}
	r.e.now = func() time.Time {
		w.mu.Lock()
		defer w.mu.Unlock()
		return w.at
	}
	return w
}

func (w *watchRig) advance(d time.Duration) {
	w.mu.Lock()
	w.at = w.at.Add(d)
	w.mu.Unlock()
}

// write puts files in the source directory, with a modification time of the rig's clock so that each write is seen.
func (w *watchRig) write(files map[string]string) {
	w.t.Helper()
	for name, body := range files {
		p := filepath.Join(w.src, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			w.t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			w.t.Fatal(err)
		}
		at := w.e.now()
		if err := os.Chtimes(p, at, at); err != nil {
			w.t.Fatal(err)
		}
	}
}

// look runs the watcher once and waits for the deployments it started.
func (w *watchRig) look() {
	w.t.Helper()
	w.e.watchOnce(context.Background(), w.seen)
	for _, ref := range []model.Ref{watchedSite, watchedRel} {
		for _, d := range w.deployments(ref) {
			if d.Status == store.StatusPending || d.Status == store.StatusRunning {
				w.await(d.ID)
			}
		}
	}
}

func (w *watchRig) deployments(ref model.Ref) []store.Deployment {
	w.t.Helper()
	page, err := w.st.ListDeployments(context.Background(), store.DeploymentFilter{Project: ref.Project, Service: ref.Service, Env: ref.Env}, "", 100)
	if err != nil {
		w.t.Fatal(err)
	}
	return page.Items
}

// served reads a file of the version that serves.
func (w *watchRig) served(ref model.Ref, name string) string {
	w.t.Helper()
	b, err := os.ReadFile(filepath.Join(SiteRoot(w.e.o.DataDir, ref), filepath.FromSlash(name)))
	if err != nil {
		w.t.Fatalf("%s does not serve %s: %v", ref, name, err)
	}
	return string(b)
}

func TestWatchPublishesAChangeOnceTheFilesSettle(t *testing.T) {
	w := newWatchRig(t)
	w.write(map[string]string{"site/index.html": "one", "dist/ext.xpi": "x1", "notes.md": "not published"})

	w.look() // first sight
	w.advance(watchSettle / 2)
	w.look() // not settled yet
	if n := len(w.deployments(watchedSite)); n != 0 {
		t.Fatalf("%d deployments before the files settled", n)
	}
	w.advance(watchSettle)
	w.look()
	got := w.deployments(watchedSite)
	if len(got) != 1 || got[0].Status != store.StatusSucceeded || got[0].Trigger != TriggerWatch || got[0].Actor != w.src {
		t.Fatalf("deployments %+v", got)
	}
	if w.served(watchedSite, "index.html") != "one" || w.served(watchedRel, "ext.xpi") != "x1" {
		t.Fatal("the files are not served")
	}
	if n := len(w.deployments(model.Of("pub", "manual", model.EnvProduction))); n != 0 {
		t.Fatal("a service without watch was deployed")
	}

	// Nothing changes: nothing is deployed again.
	w.advance(time.Minute)
	w.look()
	w.advance(time.Minute)
	w.look()
	if n := len(w.deployments(watchedSite)); n != 1 {
		t.Fatalf("%d deployments with no change", n)
	}

	// A file the service does not take changes nothing; one it takes is published, the other service left alone.
	w.advance(time.Second)
	w.write(map[string]string{"notes.md": "edited", "site/index.html": "two"})
	w.look()
	w.advance(watchSettle)
	w.look()
	if n := len(w.deployments(watchedSite)); n != 2 || w.served(watchedSite, "index.html") != "two" {
		t.Fatalf("%d deployments, serving %q", n, w.served(watchedSite, "index.html"))
	}
	if n := len(w.deployments(watchedRel)); n != 1 {
		t.Fatalf("the releases were published again (%d deployments) though their files did not change", n)
	}
}

// After a restart the watcher knows nothing: files that are what serves are left alone, a change made meanwhile is published.
func TestWatchAfterARestartPublishesOnlyWhatDiffersFromWhatServes(t *testing.T) {
	w := newWatchRig(t)
	w.write(map[string]string{"site/index.html": "one", "dist/ext.xpi": "x1"})
	wantStatus(t, w.deploy(watchedSite, Request{}), store.StatusSucceeded)

	w.write(map[string]string{"dist/ext.xpi": "x2"}) // the releases were never published: they differ from nothing
	w.look()
	w.advance(watchSettle)
	w.look()
	if n := len(w.deployments(watchedSite)); n != 1 {
		t.Fatalf("the site, already serving its files, was deployed again (%d deployments)", n)
	}
	if w.served(watchedRel, "ext.xpi") != "x2" {
		t.Fatal("the releases were not published")
	}
}

// A publication that fails (no index) is not retried in a loop: the watcher waits for the next change of the files.
func TestWatchDoesNotRetryAFailedPublicationUntilTheFilesChange(t *testing.T) {
	w := newWatchRig(t)
	w.write(map[string]string{"site/app.js": "one"})
	w.look()
	w.advance(watchSettle)
	w.look()
	got := w.deployments(watchedSite)
	if len(got) != 1 || got[0].Status != store.StatusFailed {
		t.Fatalf("deployments %+v", got)
	}
	for range 3 {
		w.advance(time.Minute)
		w.look()
	}
	if n := len(w.deployments(watchedSite)); n != 1 {
		t.Fatalf("the failed publication was retried: %d deployments", n)
	}
	w.write(map[string]string{"site/index.html": "home"})
	w.look()
	w.advance(watchSettle)
	w.look()
	if got := w.deployments(watchedSite); len(got) != 2 || w.served(watchedSite, "index.html") != "home" {
		t.Fatalf("deployments %+v", got)
	}
}

// Files the watcher cannot select (nothing matches the globs) start no deployment.
func TestWatchIgnoresADirectoryWithNothingToPublish(t *testing.T) {
	w := newWatchRig(t)
	w.write(map[string]string{"site/index.html": "one", "dist/ext.zip": "not an xpi"})
	for range 3 {
		w.look()
		w.advance(watchSettle)
	}
	if n := len(w.deployments(watchedRel)); n != 0 {
		t.Fatalf("%d deployments of files the globs do not select", n)
	}
}
