package steps

import (
	"context"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

type fakeSweepEngine struct {
	mu        sync.Mutex
	list      []docker.Container
	listLabel string
	started   map[string]time.Time
	exits     map[string]chan struct{} // closed when a running container exits
	removed   []string
	waited    map[string]time.Duration // the deadline Wait was given
}

func (f *fakeSweepEngine) ListByLabel(_ context.Context, label string) ([]docker.Container, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.listLabel = label
	return f.list, nil
}

func (f *fakeSweepEngine) Inspect(_ context.Context, id string) (*docker.Detail, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	d := &docker.Detail{Name: id}
	if t, ok := f.started[id]; ok {
		d.State.StartedAt = &t
	}
	return d, nil
}

func (f *fakeSweepEngine) Wait(ctx context.Context, id string) (int, error) {
	if dl, ok := ctx.Deadline(); ok {
		f.mu.Lock()
		if f.waited == nil {
			f.waited = map[string]time.Duration{}
		}
		f.waited[id] = time.Until(dl)
		f.mu.Unlock()
	}
	select {
	case <-f.exits[id]:
		return 0, nil
	case <-ctx.Done():
		return 0, ctx.Err()
	}
}

func (f *fakeSweepEngine) RemoveThrowaway(_ context.Context, id string) error {
	f.mu.Lock()
	f.removed = append(f.removed, id)
	f.mu.Unlock()
	return nil
}

func TestSweepRemovesTheExitedAndGivesTheRunningTheirRemainingTimeout(t *testing.T) {
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	eng := &fakeSweepEngine{
		list: []docker.Container{
			{Name: "old-exited", State: "exited"},
			{Name: "migration", State: "running", Labels: map[string]string{LabelStepTimeout: "10m0s"}},
		},
		started: map[string]time.Time{"migration": time.Now().Add(-4 * time.Minute)},
		exits:   map[string]chan struct{}{"migration": make(chan struct{})},
	}
	done, err := Sweep(context.Background(), eng, quiet)
	if err != nil {
		t.Fatal(err)
	}
	if eng.listLabel != model.LabelRole+"=step" {
		t.Errorf("label %q", eng.listLabel)
	}
	eng.mu.Lock()
	if len(eng.removed) != 1 || eng.removed[0] != "old-exited" {
		t.Errorf("the running one is left alone: %v", eng.removed)
	}
	eng.mu.Unlock()
	select {
	case <-done:
		t.Fatal("the sweep is not over while a step runs")
	case <-time.After(30 * time.Millisecond):
	}
	close(eng.exits["migration"])
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the sweep ends when the step does")
	}
	eng.mu.Lock()
	defer eng.mu.Unlock()
	if len(eng.removed) != 2 || eng.removed[1] != "migration" {
		t.Errorf("removed %v", eng.removed)
	}
	if w := eng.waited["migration"]; w < 5*time.Minute || w > 6*time.Minute+time.Second {
		t.Errorf("the wait is what is left of the 10m timeout after 4m: %s", w)
	}
}

func TestSweepRemovesAStepThatOutlivesItsBudgetAndAgentShutdownLeavesItAlone(t *testing.T) {
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	eng := &fakeSweepEngine{
		list:    []docker.Container{{Name: "stuck", State: "running", Labels: map[string]string{LabelStepTimeout: "1s"}}},
		started: map[string]time.Time{"stuck": time.Now().Add(-time.Hour)},
		exits:   map[string]chan struct{}{},
	}
	done, err := Sweep(context.Background(), eng, quiet)
	if err != nil {
		t.Fatal(err)
	}
	<-done
	if len(eng.removed) != 1 || eng.removed[0] != "stuck" {
		t.Errorf("a step past its budget is removed: %v", eng.removed)
	}

	eng = &fakeSweepEngine{
		list:  []docker.Container{{Name: "running", State: "running"}},
		exits: map[string]chan struct{}{},
	}
	ctx, cancel := context.WithCancel(context.Background())
	done, err = Sweep(ctx, eng, quiet)
	if err != nil {
		t.Fatal(err)
	}
	cancel()
	<-done
	if len(eng.removed) != 0 {
		t.Errorf("when the agent stops, the next start sweeps again: %v", eng.removed)
	}
}

func TestTimeoutLabelFallsBackToTheCeiling(t *testing.T) {
	for _, v := range []string{"", "x", "-5s", "5h"} {
		if got := timeoutLabel(map[string]string{LabelStepTimeout: v}); got != model.MaxStepTimeout {
			t.Errorf("%q: %s", v, got)
		}
	}
	if got := timeoutLabel(map[string]string{LabelStepTimeout: "90s"}); got != 90*time.Second {
		t.Errorf("%s", got)
	}
}
