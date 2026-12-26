package deploy

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/store"
)

// The roll out of a container deployment (apitypes.Rollout) is kept in its detail and written as it goes: the dashboard
// draws the two containers, the traffic, the checks and the timers from it while the deployment runs. Only the goroutine
// that runs the deployment touches it, so it needs no lock.

// rolloutEvery bounds how often the progress of a roll out (a look at the starting container, an attempt of the probe, a
// round of the soak) is written and published. A transition is written at once; progress waits until the last write is
// this old, so that a probe every few milliseconds is not a storm of writes and of events sent to every dashboard.
const rolloutEvery = 2 * time.Second

// beginRollout starts the record of the roll out of the new container name (port: its host port when it is chosen up
// front): what serves (old, when hadOld), where the visitors go, and the parts of the plan the file decides (the canary
// steps, the drain, the soak), still to come.
func (r *Run) beginRollout(order string, old store.ServiceState, hadOld bool, name string, port int) {
	now := r.e.now().UTC()
	run := r.Container().Run
	strategy := r.Detail.Strategy
	ro := &apitypes.Rollout{
		Strategy: apitypes.RolloutStrategy(strategy), Order: apitypes.RolloutOrder(order), Routed: r.Routed(),
		New:     apitypes.RolloutSlot{Container: name, Version: r.Version, HostPort: port, State: apitypes.SlotPending, Since: now},
		Traffic: apitypes.RolloutTraffic{To: apitypes.TrafficNone, Since: now},
		Canary:  []apitypes.RolloutWatch{}, Transitions: []apitypes.RolloutTransition{},
	}
	if hadOld {
		ro.Previous = &apitypes.RolloutSlot{Container: old.Container, Version: old.Version, HostPort: old.HostPort, State: apitypes.SlotServing, Since: now}
		ro.Traffic.To = apitypes.TrafficPrevious
		// Without anything serving before there are no visitors to share and nothing to drain: neither is planned.
		if run != nil && run.Canary != nil {
			for _, pct := range run.Canary.Steps {
				ro.Canary = append(ro.Canary, apitypes.RolloutWatch{
					RolloutPeriod: apitypes.RolloutPeriod{Status: apitypes.RolloutPending, DurationSeconds: run.Canary.HoldFor().Seconds()},
					Percent:       pct, Checks: []apitypes.RolloutCheck{},
				})
			}
		}
		if d := run.DrainFor(strategy); d > 0 {
			ro.Drain = &apitypes.RolloutPeriod{Status: apitypes.RolloutPending, DurationSeconds: d.Seconds()}
		}
	}
	if s := run.SoakFor(strategy); s > 0 {
		ro.Soak = &apitypes.RolloutWatch{
			RolloutPeriod: apitypes.RolloutPeriod{Status: apitypes.RolloutPending, DurationSeconds: s.Seconds()},
			Percent:       100, Checks: []apitypes.RolloutCheck{},
		}
	}
	if n := r.Container().Copies(); n > 1 {
		ro.New.Replicas = n
	}
	if hadOld && len(old.Others) > 0 {
		ro.Previous.Replicas = len(old.Others) + 1
	}
	r.Detail.Rollout = ro
	r.saveRollout()
}

// slotTo moves a container of the roll out to state.
func (r *Run) slotTo(s *apitypes.RolloutSlot, state apitypes.RolloutSlotState) {
	s.State, s.Since = state, r.e.now().UTC()
}

// trafficTo records where the visitors go now: percent is the new version's share.
func (r *Run) trafficTo(to apitypes.RolloutTrafficTarget, percent int) {
	r.Detail.Rollout.Traffic = apitypes.RolloutTraffic{To: to, Percent: percent, Since: r.e.now().UTC()}
}

// rolloutMoved records a transition, with what changed before it, and writes the roll out at once.
func (r *Run) rolloutMoved(ev apitypes.RolloutEvent, percent int, detail string) {
	ro := r.Detail.Rollout
	ro.Transitions = append(ro.Transitions, apitypes.RolloutTransition{At: r.e.now().UTC(), Event: ev, Percent: percent, Detail: clip(detail)})
	r.saveRollout()
}

// newFailed records that the new version is not fit to serve, and why.
func (r *Run) newFailed(cause error) {
	r.slotTo(&r.Detail.Rollout.New, apitypes.SlotFailed)
	r.rolloutMoved(apitypes.RolloutNewFailed, 0, cause.Error())
}

// trafficBack records that every visitor is on the previous version again.
func (r *Run) trafficBack() {
	r.trafficTo(apitypes.TrafficPrevious, 0)
	r.slotTo(r.Detail.Rollout.Previous, apitypes.SlotServing)
	r.rolloutMoved(apitypes.RolloutTrafficPrevious, 0, "")
}

// rolloutProgress writes the roll out when its last write is rolloutEvery old.
func (r *Run) rolloutProgress() {
	if r.e.now().Sub(r.rolloutSaved) >= rolloutEvery {
		r.saveRollout()
	}
}

// saveRollout writes the detail and tells the event stream the deployment moved, so that a page that shows it reads it
// again.
func (r *Run) saveRollout() {
	r.rolloutSaved = r.e.now()
	r.SaveDetail()
	r.e.publishMoved(r.ID)
}

// looked records one look of a check: its status after it, and what it found.
func (r *Run) looked(c *apitypes.RolloutCheck, status apitypes.RolloutStatus, last string) {
	at := r.e.now().UTC()
	c.Attempts++
	c.Status, c.Last, c.At = status, clip(last), &at
}

// startWatch starts a canary step or the soak: the checks of its rounds are the container, the pages of soakChecks, then
// the visitors when they judge the version.
func (r *Run) startWatch(w *apitypes.RolloutWatch) {
	now := r.e.now().UTC()
	w.Status, w.StartedAt = apitypes.RolloutRunning, &now
	checks := soakChecks(r.Container().Run)
	w.Checks = make([]apitypes.RolloutCheck, 0, len(checks)+2)
	w.Checks = append(w.Checks, apitypes.RolloutCheck{Name: "container", Status: apitypes.RolloutPending})
	for _, c := range checks {
		w.Checks = append(w.Checks, apitypes.RolloutCheck{Name: c.path, Status: apitypes.RolloutPending})
	}
	if r.visitors != nil {
		w.Checks = append(w.Checks, apitypes.RolloutCheck{Name: "visitors", Status: apitypes.RolloutPending})
	}
}

// endPeriod closes a timed part of the roll out: passed, or failed when err is not nil.
func (r *Run) endPeriod(p *apitypes.RolloutPeriod, err error) {
	now := r.e.now().UTC()
	p.FinishedAt, p.Status = &now, apitypes.RolloutPassed
	if err != nil {
		p.Status = apitypes.RolloutFailed
	}
}

// clip cuts a text recorded with a deployment (a step's detail, a cause in its roll out) to a length a page can show.
func clip(s string) string {
	if len(s) > 300 {
		return s[:300] + "…"
	}
	return s
}
