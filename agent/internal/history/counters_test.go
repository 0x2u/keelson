package history

import (
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

var (
	born    = time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)
	before  = born.Add(-time.Hour).Unix()
	later   = born.Add(time.Hour).Unix()
	shopWeb = model.Of("shop", "web", "production")
)

// look is what one cycle read of one container of shop/web: its traffic, its restarts and when its current run began.
func look(id string, created int64, rx uint64, restarts int, started time.Time) reading {
	return reading{ref: shopWeb, id: id, created: created,
		detail: &docker.Detail{RestartCount: restarts, State: docker.State{StartedAt: &started}},
		stats:  &docker.Stats{HasNetwork: true, NetRx: rx, NetTx: 2 * rx}}
}

// A service's counter only grows, whatever its containers do: a monitoring system takes a drop for a restart from zero.
func TestServiceCountersSurviveReplacedAndRestartedContainers(t *testing.T) {
	var c counters
	start, again := born.Add(-time.Hour), born.Add(30*time.Minute)
	total := func(at int, readings ...reading) ServiceCounters {
		t.Helper()
		c.count(born.Add(time.Duration(at)*time.Minute), born, readings)
		return *c.services[shopWeb]
	}
	check := func(got ServiceCounters, rx, restarts uint64) {
		t.Helper()
		if got.RxBytes != rx || got.TxBytes != 2*rx || got.Restarts != restarts {
			t.Errorf("received %d, sent %d, restarts %d; want %d, %d, %d", got.RxBytes, got.TxBytes, got.Restarts, rx, 2*rx, restarts)
		}
	}
	// A container older than the agent only says where counting starts.
	check(total(1, look("old", before, 1000, 3, start)), 0, 0)
	check(total(2, look("old", before, 1500, 3, start)), 500, 0)
	// A deployment: the new container runs beside the old one, and everything it counted is new.
	check(total(3, look("old", before, 1600, 3, start), look("new", later, 40, 0, again)), 640, 0)
	// The old one is removed: nothing is counted twice.
	check(total(4, look("new", later, 100, 0, again)), 700, 0)
	// It crashes and is restarted: the engine's counters start again from zero, and have already passed the old value.
	check(total(5, look("new", later, 150, 1, again.Add(time.Minute))), 850, 1)
	check(total(6, look("new", later, 30, 3, again.Add(2*time.Minute))), 880, 3)
	// While it restarts there is no sample: nothing moves, and the series stays.
	got := total(7, reading{ref: shopWeb, id: "new", created: later, detail: &docker.Detail{RestartCount: 4}})
	check(got, 880, 4)
	if !got.Network {
		t.Error("a container that is restarting still has a network of its own")
	}
}

func TestAServiceOnTheHostNetworkHasNoNetworkFigures(t *testing.T) {
	var c counters
	c.count(born.Add(time.Minute), born, []reading{{ref: shopWeb, id: "h", created: later,
		detail: &docker.Detail{RestartCount: 2}, stats: &docker.Stats{}}})
	got := *c.services[shopWeb]
	if got.Network || got.Restarts != 2 {
		t.Errorf("no network figures, but restarts: %+v", got)
	}
}

func TestCountersAreThoseOfTheLatestCycle(t *testing.T) {
	r := New(&fakeEngine{}, &fakeSink{}, nil)
	at := born.Add(time.Minute)
	r.counts.count(at, born, []reading{look("a", later, 10, 0, born)})
	if got := r.Counters(at); len(got) != 1 || got[0].RxBytes != 10 {
		t.Errorf("%+v", got)
	}
	if got := r.Counters(at.Add(time.Second)); got != nil {
		t.Errorf("a sampling that stopped says nothing: %+v", got)
	}
	r.counts.count(at.Add(time.Minute), born, nil)
	if got := r.Counters(at); len(got) != 0 {
		t.Errorf("a service without a container has no series: %+v", got)
	}
}
