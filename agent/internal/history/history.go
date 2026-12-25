// Package history keeps a short record of what the containers use: every interval it takes one sample of each running
// container and stores it. What is older than platform.retention is deleted by store.Prune, not here. It is what the
// dashboard charts.
package history

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

const (
	// Interval is the time between two cycles: 2,880 samples a day for a container.
	Interval = 30 * time.Second

	sampleTimeout = 5 * time.Second
	parallel      = 8
)

// Engine is what the recorder needs from Docker.
type Engine interface {
	ListContainers(ctx context.Context, all bool) ([]docker.Container, error)
	Stats(ctx context.Context, id string, fn func(docker.Stats) error) error
	Inspect(ctx context.Context, id string) (*docker.Detail, error)
}

// Sink stores what was sampled.
type Sink interface {
	AddStats(ctx context.Context, samples []store.StatSample) error
}

// HostSink stores what was sampled of the host.
type HostSink interface {
	AddHostSample(ctx context.Context, x store.HostSample) error
}

// Recorder samples the running containers, and the host when it is given a way to.
type Recorder struct {
	eng  Engine
	out  Sink
	log  *slog.Logger
	now  func() time.Time
	host func() sysinfo.Host
	hout HostSink
	// born is when the recorder was made: the start of its counters (see counters.go).
	born   time.Time
	mu     sync.Mutex
	counts counters
}

// New returns a Recorder.
func New(eng Engine, out Sink, log *slog.Logger) *Recorder {
	if log == nil {
		log = slog.Default()
	}
	return &Recorder{eng: eng, out: out, log: log, now: time.Now, born: time.Now()}
}

// SampleHost makes every cycle also record the host's load, memory and disk, as read returns them (sysinfo.Read in
// production), into out.
func (r *Recorder) SampleHost(read func() sysinfo.Host, out HostSink) {
	r.host, r.hout = read, out
}

// Run takes a sample now and then every Interval until ctx ends.
func (r *Recorder) Run(ctx context.Context) {
	t := time.NewTicker(Interval)
	defer t.Stop()
	for {
		if err := r.Sample(ctx); err != nil && ctx.Err() == nil {
			r.log.Warn("stats sampling failed", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// serviceOf is the service a container serves, read from its labels (a name is never parsed), and the zero reference
// for every other container. The history of a service follows it across deployments, each of which runs a new
// container; a step or a job container is a one-off and, like a container the agent does not manage, is recorded under
// its own name.
func serviceOf(c docker.Container) model.Ref {
	if c.Labels[model.LabelManaged] != "true" {
		return model.Ref{}
	}
	if role := c.Labels[model.LabelRole]; role != model.RoleService && role != model.RolePrevious {
		return model.Ref{}
	}
	ref := model.Ref{Project: c.Labels[model.LabelProject], Service: c.Labels[model.LabelService], Env: c.Labels[model.LabelEnv]}
	if !ref.Valid() {
		return model.Ref{}
	}
	return ref
}

// Sample takes one cycle: every running container once, all stamped with the same instant. A container that cannot be sampled (it stopped meanwhile) is skipped: the others still count.
func (r *Recorder) Sample(ctx context.Context) error {
	at := r.now()
	// The host does not depend on the engine: its load is worth recording while the engine is down, which is when it is
	// most interesting.
	hostErr := r.sampleHost(ctx, at)
	list, err := r.eng.ListContainers(ctx, false)
	if err != nil {
		return err
	}

	var (
		mu       sync.Mutex
		samples  []store.StatSample
		readings []reading
		wg       sync.WaitGroup
		slots    = make(chan struct{}, parallel)
	)
	for _, c := range list {
		wg.Add(1)
		slots <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-slots }()
			read := reading{ref: serviceOf(c), id: c.ID, created: c.Created}
			if read.ref != (model.Ref{}) {
				// Before the sample, so that a restart between the two is seen at the next cycle rather than missed.
				read.detail = r.inspect(ctx, c.ID)
			}
			st, ok := r.one(ctx, c.ID)
			if ok {
				read.stats = &st
			}
			mu.Lock()
			defer mu.Unlock()
			if read.ref != (model.Ref{}) {
				readings = append(readings, read)
			}
			if ok {
				samples = append(samples, store.StatSample{Time: at, Ref: read.ref, Container: c.Name, CPUPercent: st.CPUPercent, MemUsage: st.MemUsage, MemLimit: st.MemLimit})
			}
		}()
	}
	wg.Wait()

	r.mu.Lock()
	r.counts.count(at, r.born, readings)
	r.mu.Unlock()

	if err := r.out.AddStats(ctx, samples); err != nil {
		return err
	}
	return hostErr
}

// sampleHost records one cycle of the host.
func (r *Recorder) sampleHost(ctx context.Context, at time.Time) error {
	if r.host == nil {
		return nil
	}
	h := r.host()
	x := store.HostSample{Time: at}
	if h.Load != nil {
		x.Load = &h.Load.One
	}
	if h.Memory != nil {
		x.MemTotal, x.MemAvailable = h.Memory.Total, h.Memory.Available
	}
	if h.Disk != nil {
		x.DiskTotal, x.DiskFree = h.Disk.Total, h.Disk.Free
	}
	return r.hout.AddHostSample(ctx, x)
}

func (r *Recorder) inspect(ctx context.Context, id string) *docker.Detail {
	ctx, cancel := context.WithTimeout(ctx, sampleTimeout)
	defer cancel()
	d, err := r.eng.Inspect(ctx, id)
	if err != nil {
		return nil // gone since the list
	}
	return d
}

// one returns the second sample of a container's stream: the first has no CPU baseline.
func (r *Recorder) one(ctx context.Context, id string) (docker.Stats, bool) {
	ctx, cancel := context.WithTimeout(ctx, sampleTimeout)
	defer cancel()
	var last docker.Stats
	n := 0
	_ = r.eng.Stats(ctx, id, func(s docker.Stats) error {
		last = s
		if n++; n >= 2 {
			return docker.ErrStop
		}
		return nil
	})
	return last, n >= 2
}
