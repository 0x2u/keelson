package history

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

type fakeEngine struct {
	list    []docker.Container
	listErr error
	// stats gives the CPU of the second sample of a container; a missing entry makes its stream fail.
	cpu map[string]float64
}

func (f *fakeEngine) ListContainers(_ context.Context, all bool) ([]docker.Container, error) {
	if all {
		panic("only running containers are sampled")
	}
	return f.list, f.listErr
}

func (f *fakeEngine) Inspect(context.Context, string) (*docker.Detail, error) {
	return nil, errors.New("no such container")
}

func (f *fakeEngine) Stats(_ context.Context, id string, fn func(docker.Stats) error) error {
	cpu, ok := f.cpu[id]
	if !ok {
		return errors.New("no such container")
	}
	// The first sample of a stream has no CPU baseline.
	for i, c := range []float64{0, cpu} {
		if err := fn(docker.Stats{CPUPercent: c, MemUsage: uint64(100 + i), MemLimit: 1000}); err != nil {
			if errors.Is(err, docker.ErrStop) {
				return nil
			}
			return err
		}
	}
	return nil
}

type fakeSink struct {
	mu      sync.Mutex
	samples []store.StatSample
}

func (s *fakeSink) AddStats(_ context.Context, in []store.StatSample) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.samples = append(s.samples, in...)
	return nil
}

func ctr(id, name string, labels map[string]string) docker.Container {
	return docker.Container{ID: id, Name: name, State: "running", Labels: labels}
}

func managed(role, project, service, env string) map[string]string {
	return model.Of(project, service, env).Labels(role)
}

func TestSampleStampsOneCycleAndSkipsWhatCannotBeSampled(t *testing.T) {
	eng := &fakeEngine{
		list: []docker.Container{
			ctr("1", "shop-web-aaaa", managed(model.RoleService, "shop", "web", "production")),
			ctr("2", "plain", nil),
			ctr("3", "gone", nil), // stopped between the listing and the sample
			ctr("4", "shop-web-step-1", managed(model.RoleStep, "shop", "web", "production")),
			ctr("5", "shop-web-staging.prev", managed(model.RolePrevious, "shop", "web", "staging")),
			ctr("6", "lookalike", map[string]string{model.LabelProject: "shop", model.LabelService: "web", model.LabelEnv: "production"}),
		},
		cpu: map[string]float64{"1": 12, "2": 3, "4": 50, "5": 60, "6": 1},
	}
	sink := &fakeSink{}
	r := New(eng, sink, slog.New(slog.NewTextHandler(io.Discard, nil)))
	at := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	r.now = func() time.Time { return at }

	if err := r.Sample(context.Background()); err != nil {
		t.Fatal(err)
	}
	sort.Slice(sink.samples, func(i, j int) bool { return sink.samples[i].Container < sink.samples[j].Container })
	var got []string
	for _, s := range sink.samples {
		if !s.Time.Equal(at) {
			t.Errorf("%s: containers of one cycle must share its instant, got %s", s.Container, s.Time)
		}
		got = append(got, s.Container+"→"+s.Ref.String())
	}
	// A service's containers (either version) are recorded under its reference, read from the labels; a step container,
	// a container the agent does not manage and one that merely looks like a service are recorded under their own name.
	zero := model.Ref{}.String()
	want := []string{"lookalike→" + zero, "plain→" + zero, "shop-web-aaaa→shop/web@production", "shop-web-staging.prev→shop/web@staging", "shop-web-step-1→" + zero}
	if len(got) != len(want) {
		t.Fatalf("got %v want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("got %v want %v", got, want)
		}
	}
	for _, s := range sink.samples {
		if s.Container == "shop-web-aaaa" && (s.CPUPercent != 12 || s.MemUsage != 101) {
			t.Errorf("the second sample of the stream is the one to keep (the first has no CPU baseline): %+v", s)
		}
	}
}

func TestSampleReportsAnEngineThatCannotBeListed(t *testing.T) {
	r := New(&fakeEngine{listErr: errors.New("socket closed")}, &fakeSink{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err := r.Sample(context.Background()); err == nil {
		t.Fatal("an engine that cannot be listed is an error, not an empty cycle")
	}
}

type fakeHostSink struct {
	samples []store.HostSample
	err     error
}

func (s *fakeHostSink) AddHostSample(_ context.Context, x store.HostSample) error {
	s.samples = append(s.samples, x)
	return s.err
}

func TestSampleRecordsTheHostInTheSameCycleEvenWhenTheEngineIsDown(t *testing.T) {
	load := 0.75
	host := sysinfo.Host{
		Load:   &sysinfo.Load{One: load},
		Memory: &sysinfo.Memory{Total: 1000, Available: 400},
		Disk:   &sysinfo.Disk{Total: 5000, Free: 1000},
	}
	hs := &fakeHostSink{}
	at := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)

	r := New(&fakeEngine{listErr: errors.New("socket closed")}, &fakeSink{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	r.now = func() time.Time { return at }
	r.SampleHost(func() sysinfo.Host { return host }, hs)
	if err := r.Sample(context.Background()); err == nil {
		t.Fatal("the engine error is still reported")
	}
	if len(hs.samples) != 1 {
		t.Fatalf("the host is sampled whatever the engine does: %+v", hs.samples)
	}
	x := hs.samples[0]
	if !x.Time.Equal(at) || x.Load == nil || *x.Load != load || x.MemTotal != 1000 || x.MemAvailable != 400 || x.DiskTotal != 5000 || x.DiskFree != 1000 {
		t.Errorf("unexpected sample: %+v", x)
	}
}

func TestSampleLeavesOutWhatTheHostDoesNotExpose(t *testing.T) {
	hs := &fakeHostSink{}
	r := New(&fakeEngine{}, &fakeSink{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	r.SampleHost(func() sysinfo.Host { return sysinfo.Host{} }, hs)
	if err := r.Sample(context.Background()); err != nil {
		t.Fatal(err)
	}
	if x := hs.samples[0]; x.Load != nil || x.MemTotal != 0 || x.DiskTotal != 0 {
		t.Errorf("an unreadable host is recorded as nothing, not as zeros that read as a full disk: %+v", x)
	}
}

func TestSampleWithoutAHostReaderRecordsNoHost(t *testing.T) {
	r := New(&fakeEngine{}, &fakeSink{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err := r.Sample(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestReplicasShareTheirMemoryLimitsUpToThatOfTheHost(t *testing.T) {
	made := func(id string) map[string]string {
		l := managed(model.RoleService, "shop", "web", "production")
		l[model.LabelDeployment] = id
		return l
	}
	eng := &fakeEngine{
		list: []docker.Container{ctr("1", "a", made("new")), ctr("2", "a-2", made("new")), ctr("3", "a-3", made("new")), ctr("4", "b", made("old"))},
		cpu:  map[string]float64{"1": 1, "2": 1, "3": 1, "4": 1},
	}
	for _, c := range []struct{ host, want uint64 }{{0, 3000}, {8000, 3000}, {2500, 2500}} {
		sink := &fakeSink{}
		r := New(eng, sink, slog.New(slog.NewTextHandler(io.Discard, nil)))
		r.SampleHost(func() sysinfo.Host { return sysinfo.Host{Memory: &sysinfo.Memory{Total: c.host}} }, noHost{})
		if err := r.Sample(context.Background()); err != nil {
			t.Fatal(err)
		}
		for _, s := range sink.samples {
			want := c.want
			if s.Container == "b" { // another version, for the moment both run
				want = 1000
			}
			if s.MemLimit != want {
				t.Errorf("host %d: %s has %d, want %d", c.host, s.Container, s.MemLimit, want)
			}
		}
	}
}

type noHost struct{}

func (noHost) AddHostSample(context.Context, store.HostSample) error { return nil }
