package notify

import (
	"context"
	"fmt"
	"log/slog"
	"sync/atomic"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ServiceState is what the watcher needs to know about one container service of the configuration.
type ServiceState struct {
	Ref model.Ref
	// Present is false when the service has no container: not deployed yet, or gone.
	Present    bool
	Running    bool
	Restarting bool
	Health     string // "starting", "healthy", "unhealthy" or "" without a HEALTHCHECK
	// Short says how many replicas serve when some do not and the service still does; the rest is then said of one that
	// serves.
	Short    string
	ExitCode int
	// Busy means a deployment is changing the service right now: its container is
	// expected to stop, start and be unhealthy for a while.
	Busy bool
	// Stopped means the file stops the service (enabled: false): its container is meant to be down, which is no outage,
	// and no other field says anything.
	Stopped bool
}

// Source reports the state of every container service of the configuration.
type Source interface {
	Observe(ctx context.Context) ([]ServiceState, error)
}

// Watcher turns changes in service state into service.down, service.degraded and service.recovered events.
//
// An alert needs several bad observations in a row, so a restart or a deploy
// that takes a few seconds does not page anyone, and a service is announced once
// when it goes down and once when it is back, not on every observation.
type Watcher struct {
	src       Source
	emit      func(Event)
	every     time.Duration
	threshold int
	log       *slog.Logger
	now       func() time.Time
	services  map[model.Ref]*watched
	// cooldown is how long (a time.Duration) after a service.down the next one for the same service is held back; 0
	// sends every one. It is atomic because a reload of the configuration changes it while the watcher runs.
	cooldown atomic.Int64
	// record, when set, is told when a service goes down and when it is up again: see NewAvailabilityWatcher.
	record AvailabilitySink
}

// Observation rhythm of the service watcher: three bad observations 15 s apart make a service down, so a restart or a
// slow deploy stays quiet. The alerts and the availability record use the same, so that they say the same thing.
const (
	WatchEvery     = 15 * time.Second
	WatchThreshold = 3
)

// AvailabilitySink keeps the service's up and down transitions. *store.Store is one.
type AvailabilitySink interface {
	// DownStates says, for each service on record, whether it was down at its last transition.
	DownStates(ctx context.Context) (map[model.Ref]bool, error)
	RecordTransition(ctx context.Context, ref model.Ref, down bool, at time.Time) error
}

// NewAvailabilityWatcher watches the services like the one behind the alerts, and records when each goes down and comes
// back instead of sending anything. It judges the same way (the consecutive-observation threshold, no verdict while a
// service is being deployed or warming up) but not the alert cooldown: a service that is down is recorded as down
// whether or not its alert was held back. An incident that was open when the agent stopped stays open until the service
// is seen healthy.
func NewAvailabilityWatcher(src Source, sink AvailabilitySink, log *slog.Logger) *Watcher {
	w := NewWatcher(src, func(Event) {}, WatchEvery, WatchThreshold, log)
	w.record = sink
	return w
}

type watched struct {
	seen     bool // the service has had a container while we were watching
	bad      int
	down     bool // the service is down for the availability record: bad reached the threshold, no recovery since
	recorded bool // the record has a state for the service
	alerted  bool
	held     bool // a service.down is waiting for the cooldown to end
	since    time.Time
	lastDown time.Time // when service.down was last sent for the service
	short    int       // observations in a row with fewer replicas than the service has
	degraded bool      // service.degraded was sent, and the service has not had all its replicas since
	lastFew  time.Time // when service.degraded was last sent for the service
}

// NewWatcher watches src every interval; threshold consecutive bad
// observations make a service "down".
func NewWatcher(src Source, emit func(Event), every time.Duration, threshold int, log *slog.Logger) *Watcher {
	if log == nil {
		log = slog.Default()
	}
	return &Watcher{src: src, emit: emit, every: every, threshold: threshold, log: log, now: time.Now, services: map[model.Ref]*watched{}}
}

// SetCooldown holds back a service.down while the previous one for the same service is younger than d: a flapping
// service then sends one pair of messages per cooldown, not one per cycle. The first service.down of a service is never
// held. It may be called while the watcher runs.
func (w *Watcher) SetCooldown(d time.Duration) { w.cooldown.Store(int64(d)) }

// problem describes what is wrong with a service, or "" if nothing is.
func problem(s ServiceState) string {
	switch {
	case !s.Present:
		return "The container is gone"
	case s.Restarting:
		return "The container keeps restarting"
	case !s.Running:
		return fmt.Sprintf("The container is not running (exit code %d)", s.ExitCode)
	case s.Health == "unhealthy":
		return "The container is unhealthy"
	}
	return ""
}

// Check makes one observation pass.
func (w *Watcher) Check(ctx context.Context) error {
	states, err := w.src.Observe(ctx)
	if err != nil {
		return err
	}
	listed := make(map[model.Ref]bool, len(states))
	cooldown := time.Duration(w.cooldown.Load())
	for _, a := range states {
		listed[a.Ref] = true
		st := w.services[a.Ref]
		if st == nil {
			st = &watched{}
			w.services[a.Ref] = st
		}
		if a.Stopped {
			// Down on purpose: nothing to alert, and an incident that was open ends here, as it would if the service came
			// back. Whatever follows (the service started again) is judged afresh.
			st.bad, st.alerted, st.held, st.short, st.degraded = 0, false, false, 0, false
			if st.down {
				st.down = false
				w.persist(ctx, a.Ref, false)
			}
			continue
		}
		if a.Present {
			st.seen = true
		}
		if a.Busy {
			st.bad, st.short = 0, 0 // the swap window leaves no verdict, and its observations must not add up with later ones
		}
		if !st.seen || a.Busy || (a.Present && a.Running && a.Health == "starting") {
			continue // never deployed, being replaced, or still warming up: no verdict
		}

		if p := problem(a); p != "" {
			st.short = 0
			st.bad++
			if st.bad >= w.threshold && !st.down {
				st.down, st.recorded = true, true
				w.persist(ctx, a.Ref, true)
			}
			if st.bad >= w.threshold && !st.alerted {
				now := w.now()
				if !st.lastDown.IsZero() && now.Sub(st.lastDown) < cooldown {
					// A flapping service: the last alert is too recent. If it is still down when the cooldown ends,
					// it alerts then; if it came back before, nobody is told about the blip.
					if !st.held {
						st.held = true
						w.log.Info("service.down held back: the service alerted recently", "ref", a.Ref.String(), "cooldown", cooldown)
					}
					continue
				}
				st.alerted, st.held, st.since, st.lastDown = true, false, now, now
				w.emit(Event{
					Type: EventServiceDown, Severity: SeverityCritical, Ref: a.Ref,
					Title: a.Ref.String() + " is down", Message: p + ".",
				})
			}
			continue
		}
		st.bad, st.held = 0, false
		if st.down || !st.recorded {
			st.down, st.recorded = false, true
			w.persist(ctx, a.Ref, false) // the first healthy verdict of a service starts its record
		}
		if st.alerted {
			st.alerted, st.degraded = false, false
			w.emit(Event{
				Type: EventServiceRecovered, Severity: SeverityInfo, Ref: a.Ref,
				Title:   a.Ref.String() + " is back",
				Message: fmt.Sprintf("It was down for %s.", w.now().Sub(st.since).Round(time.Second)),
			})
		}
		w.checkReplicas(a, st, cooldown)
	}
	// A service that left the configuration while down is no longer down: its incident ends with it.
	for ref, st := range w.services {
		if !listed[ref] && st.down {
			st.down, st.bad, st.alerted, st.held = false, 0, false, false
			w.persist(ctx, ref, false)
		}
	}
	return nil
}

// checkReplicas says once that a service that serves lost some of its replicas, and once that it has them all again. It is
// no outage: the availability record knows nothing of it.
func (w *Watcher) checkReplicas(a ServiceState, st *watched, cooldown time.Duration) {
	if a.Short == "" {
		st.short = 0
		if st.degraded {
			st.degraded = false
			w.emit(Event{
				Type: EventServiceRecovered, Severity: SeverityInfo, Ref: a.Ref,
				Title: a.Ref.String() + " has all its replicas again", Message: "Every replica serves.",
			})
		}
		return
	}
	st.short++
	now := w.now()
	if st.short < w.threshold || st.degraded || (!st.lastFew.IsZero() && now.Sub(st.lastFew) < cooldown) {
		return
	}
	st.degraded, st.lastFew = true, now
	w.emit(Event{
		Type: EventServiceDegraded, Severity: SeverityWarning, Ref: a.Ref,
		Title: a.Ref.String() + " runs short of replicas", Message: a.Short + ". The others take its visitors.",
	})
}

// persist tells the availability record about a transition. A record that cannot be written is logged, not retried: the
// next transition writes its own row.
func (w *Watcher) persist(ctx context.Context, ref model.Ref, down bool) {
	if w.record == nil {
		return
	}
	if err := w.record.RecordTransition(ctx, ref, down, w.now()); err != nil && ctx.Err() == nil {
		w.log.Warn("service availability could not be recorded", "ref", ref.String(), "down", down, "err", err)
	}
}

// seed loads the state the record ended with, so that a service that was down when the agent stopped is still one now, and
// a service that was up is not recorded as newly seen.
func (w *Watcher) seed(ctx context.Context) {
	if w.record == nil {
		return
	}
	known, err := w.record.DownStates(ctx)
	if err != nil {
		w.log.Warn("service availability could not be read", "err", err)
		return
	}
	for ref, down := range known {
		st := &watched{recorded: true, down: down}
		if down {
			st.seen = true // it has been judged: a missing container counts against it
		}
		w.services[ref] = st
	}
}

// Run checks every interval until ctx ends.
func (w *Watcher) Run(ctx context.Context) {
	w.seed(ctx)
	t := time.NewTicker(w.every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if err := w.Check(ctx); err != nil && ctx.Err() == nil {
				w.log.Warn("service watcher could not observe the services", "err", err)
			}
		}
	}
}
