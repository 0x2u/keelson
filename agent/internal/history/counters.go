package history

import (
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// The engine counts a container's traffic and restarts from the start of that container, and a service changes containers
// with every deployment. A counter summed over the containers of the moment would drop at each switch, which a monitoring
// system takes for a restart from zero and counts again. So the recorder adds what each container counted since the last
// look to a total per service: it only grows, and starts at zero when the agent does.

// ServiceCounters are what the containers of one service counted since the agent started.
type ServiceCounters struct {
	model.Ref
	// Network is false when none of its containers has figures of its own (they are on the host's network): RxBytes and
	// TxBytes then say nothing.
	Network          bool
	RxBytes, TxBytes uint64
	// Restarts are those the engine's restart policy made.
	Restarts uint64
}

// forgetAfter is how long a container that is not listed stays remembered, so that one stopped and started again is not
// counted twice.
const forgetAfter = 24 * time.Hour

// reading is what one look at a service's container found.
type reading struct {
	ref     model.Ref
	id      string
	created int64
	// detail is nil when the container could not be inspected, stats when it gave no sample.
	detail *docker.Detail
	stats  *docker.Stats
}

// lastSeen is what a container had counted when it was last read.
type lastSeen struct {
	at      time.Time
	started time.Time // of the container's current run: the network counts from zero again with each
	rx, tx  uint64
	net     bool
	// restarts is -1 until the container was inspected.
	restarts int
}

type counters struct {
	containers map[string]*lastSeen
	services   map[model.Ref]*ServiceCounters
	// present are the services of the latest cycle, at is its instant.
	present []model.Ref
	at      time.Time
}

// since is how much a counter grew from last to now: all of it when it went back, having started again from zero.
func since(last, now uint64) uint64 {
	if now < last {
		return now
	}
	return now - last
}

// count adds one cycle to the totals. born is when the agent started: a container created later counted nothing the agent
// has not seen, an older one only sets where counting begins.
func (c *counters) count(at, born time.Time, readings []reading) {
	if c.containers == nil {
		c.containers, c.services = map[string]*lastSeen{}, map[model.Ref]*ServiceCounters{}
	}
	present := map[model.Ref]bool{}
	network := map[model.Ref]bool{}
	for _, r := range readings {
		total := c.services[r.ref]
		if total == nil {
			total = &ServiceCounters{Ref: r.ref}
			c.services[r.ref] = total
		}
		present[r.ref] = true
		fresh := r.created >= born.Unix()
		last := c.containers[r.id]
		if last == nil {
			last = &lastSeen{restarts: -1}
			c.containers[r.id] = last
		}
		last.at = at
		if d := r.detail; d != nil {
			switch {
			case last.restarts >= 0:
				total.Restarts += since(uint64(last.restarts), uint64(d.RestartCount))
			case fresh:
				total.Restarts += uint64(d.RestartCount)
			}
			last.restarts = d.RestartCount
			if d.State.StartedAt != nil && !d.State.StartedAt.Equal(last.started) {
				if !last.started.IsZero() {
					last.rx, last.tx = 0, 0
				}
				last.started = *d.State.StartedAt
			}
		}
		if s := r.stats; s != nil && s.HasNetwork {
			network[r.ref] = true
			if last.net || fresh {
				total.RxBytes += since(last.rx, s.NetRx)
				total.TxBytes += since(last.tx, s.NetTx)
			}
			last.rx, last.tx, last.net = s.NetRx, s.NetTx, true
		}
		if r.stats == nil && last.net {
			network[r.ref] = true // no sample this time (it is restarting): the series goes on
		}
	}
	c.present = c.present[:0]
	for ref := range present {
		c.services[ref].Network = network[ref]
		c.present = append(c.present, ref)
	}
	slices.SortFunc(c.present, func(a, b model.Ref) int { return strings.Compare(a.String(), b.String()) })
	for id, last := range c.containers {
		if at.Sub(last.at) > forgetAfter {
			delete(c.containers, id)
		}
	}
	c.at = at
}

// Counters returns the totals of the services that had a running container at the latest cycle, when that cycle is not
// older than after.
func (r *Recorder) Counters(after time.Time) []ServiceCounters {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.counts.at.Before(after) {
		return nil
	}
	out := make([]ServiceCounters, len(r.counts.present))
	for i, ref := range r.counts.present {
		out[i] = *r.counts.services[ref]
	}
	return out
}
