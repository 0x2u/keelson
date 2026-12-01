package steps

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// play scripts one container: what it prints, how it ends, and what the engine does on the way.
type play struct {
	lines     []string
	exit      int
	gate      chan struct{} // the container runs until it is closed or the context ends
	createErr error
}

// fakeEngine records what the runner asks of Docker and plays the containers it is told to, in the order they are created.
type fakeEngine struct {
	mu      sync.Mutex
	script  []play
	specs   []docker.ContainerSpec
	plays   map[string]play
	removed []string
	pulled  []string
	pullErr error
	auths   []string
	images  []string // removed
}

func (f *fakeEngine) Create(_ context.Context, s docker.ContainerSpec) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	p := play{}
	if len(f.specs) < len(f.script) {
		p = f.script[len(f.specs)]
	}
	if p.createErr != nil {
		return "", p.createErr
	}
	f.specs = append(f.specs, s)
	if f.plays == nil {
		f.plays = map[string]play{}
	}
	f.plays[s.Name] = p
	return s.Name, nil
}

func (f *fakeEngine) play(name string) play {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.plays[name]
}

func (f *fakeEngine) Start(context.Context, string) error { return nil }

func (f *fakeEngine) Wait(ctx context.Context, id string) (int, error) {
	p := f.play(id)
	if p.gate != nil {
		select {
		case <-p.gate:
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	}
	return p.exit, nil
}

func (f *fakeEngine) Logs(_ context.Context, id string, _ docker.LogOptions, fn func(docker.LogLine) error) error {
	for _, l := range f.play(id).lines {
		if err := fn(docker.LogLine{Stream: "stdout", Line: l}); err != nil {
			return err
		}
	}
	return nil
}

func (f *fakeEngine) RemoveThrowaway(_ context.Context, id string) error {
	f.mu.Lock()
	f.removed = append(f.removed, id)
	f.mu.Unlock()
	return nil
}

func (f *fakeEngine) Pull(_ context.Context, repo, ref, auth string, progress func(string)) error {
	f.mu.Lock()
	f.pulled = append(f.pulled, repo+" "+ref)
	f.auths = append(f.auths, auth)
	err := f.pullErr
	f.mu.Unlock()
	progress("Status: Downloaded newer image for " + repo)
	return err
}

func (f *fakeEngine) RemoveImage(_ context.Context, ref string) error {
	f.mu.Lock()
	f.images = append(f.images, ref)
	f.mu.Unlock()
	return nil
}

func (f *fakeEngine) containers() []docker.ContainerSpec {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]docker.ContainerSpec(nil), f.specs...)
}

type fakeBuilder struct {
	mu       sync.Mutex
	reqs     []build.DirRequest
	acquired int
	released int
	queue    int
	acqErr   error
	buildErr error
	lines    []string
}

func (b *fakeBuilder) Acquire(context.Context) (func(), error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.acqErr != nil {
		return nil, b.acqErr
	}
	b.acquired++
	return func() { b.mu.Lock(); b.released++; b.mu.Unlock() }, nil
}

func (b *fakeBuilder) QueueLength() int { return b.queue }

func (b *fakeBuilder) BuildDir(_ context.Context, req build.DirRequest, emit build.Emit) error {
	b.mu.Lock()
	b.reqs = append(b.reqs, req)
	b.mu.Unlock()
	for _, l := range b.lines {
		emit("info", l)
	}
	return b.buildErr
}

type fakeRegistries struct {
	auth string
	err  error
	seen []string
}

func (r *fakeRegistries) Auth(_ context.Context, repo string) (string, error) {
	r.seen = append(r.seen, repo)
	return r.auth, r.err
}

type fakeBackups struct {
	dbs   []model.Ref
	err   error
	lines []string
}

func (b *fakeBackups) BackupBeforeDeploy(_ context.Context, db model.Ref, out func(string)) error {
	b.dbs = append(b.dbs, db)
	for _, l := range b.lines {
		out(l)
	}
	return b.err
}

var testRef = model.Ref{Project: "shop", Service: "web", Env: "staging"}

func newRunner(t *testing.T, d Deps) *DockerRunner {
	t.Helper()
	if d.Log == nil {
		d.Log = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	if d.UID == 0 && d.GID == 0 {
		d.UID, d.GID = 1234, 5678
	}
	return New(d)
}

func request(st model.Step) Request {
	return Request{Ref: testRef, Deployment: "d1", Version: "v9", Step: st}
}

func runStep(name string, r model.RunStep) model.Step {
	return model.Step{Name: name, Action: model.Action{Run: &r}}
}

func image(name string) model.ImageRef { return model.ImageRef{Name: name} }

func dur(d time.Duration) *model.Duration { v := model.Duration(d); return &v }

func run(t *testing.T, r *DockerRunner, req Request) (string, error) {
	t.Helper()
	var out bytes.Buffer
	err := r.Run(context.Background(), req, &out)
	return out.String(), err
}

func mustContain(t *testing.T, got string, wants ...string) {
	t.Helper()
	for _, w := range wants {
		if !strings.Contains(got, w) {
			t.Errorf("missing %q in:\n%s", w, got)
		}
	}
}

func mustNotContain(t *testing.T, got string, nots ...string) {
	t.Helper()
	for _, n := range nots {
		if strings.Contains(got, n) {
			t.Errorf("%q must not appear in:\n%s", n, got)
		}
	}
}

func envOf(spec docker.ContainerSpec) map[string]string {
	m := map[string]string{}
	for _, e := range spec.Env {
		k, v, _ := strings.Cut(e, "=")
		m[k] = v
	}
	return m
}

var errBoom = errors.New("boom")
