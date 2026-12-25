package deploy

import (
	"slices"
	"sync"

	"github.com/0x2u/keelson/agent/internal/store"
)

// DurationBounds are the upper bounds, in seconds, of the buckets of DurationCounts.
var DurationBounds = []float64{5, 10, 30, 60, 120, 300, 600, 900, 1800, 3600}

// The outcomes a deployment that ran can have: each has its counts from the start, so that the first deployment of an
// outcome shows as an increase.
var outcomes = []string{store.StatusSucceeded, store.StatusFailed, store.StatusRolledBack, store.StatusRollbackFailed, store.StatusCancelled}

// DurationCounts is how long the deployments that ran and ended with one status took, since the agent started.
type DurationCounts struct {
	Status string
	// Buckets[i] counts those of at most DurationBounds[i] seconds and above the bound before, the last those above all.
	Buckets []int64
	Seconds float64
}

type durations struct {
	mu     sync.Mutex
	counts map[string]*DurationCounts
}

// observe counts a deployment that ran to its end. One that never started (cancelled while it waited) has no duration.
func (d *durations) observe(dep store.Deployment) {
	if dep.StartedAt == nil || dep.FinishedAt == nil {
		return
	}
	seconds := max(dep.FinishedAt.Sub(*dep.StartedAt).Seconds(), 0)
	d.mu.Lock()
	defer d.mu.Unlock()
	c := d.of(dep.Status)
	i, _ := slices.BinarySearch(DurationBounds, seconds)
	c.Buckets[i]++
	c.Seconds += seconds
}

func (d *durations) of(status string) *DurationCounts {
	if d.counts == nil {
		d.counts = map[string]*DurationCounts{}
	}
	c := d.counts[status]
	if c == nil {
		c = &DurationCounts{Status: status, Buckets: make([]int64, len(DurationBounds)+1)}
		d.counts[status] = c
	}
	return c
}

// Durations returns the durations of the deployments of this run of the agent, by outcome.
func (e *Engine) Durations() []DurationCounts {
	e.durations.mu.Lock()
	defer e.durations.mu.Unlock()
	out := make([]DurationCounts, len(outcomes))
	for i, status := range outcomes {
		c := *e.durations.of(status)
		c.Buckets = slices.Clone(c.Buckets)
		out[i] = c
	}
	return out
}
