package deploy

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// rolloutOf reads the roll out a deployment recorded.
func rolloutOf(t *testing.T, d store.Deployment) *apitypes.Rollout {
	t.Helper()
	var det Detail
	if err := json.Unmarshal(d.Detail, &det); err != nil {
		t.Fatal(err)
	}
	if det.Rollout == nil {
		t.Fatalf("no roll out in %s", d.Detail)
	}
	return det.Rollout
}

// transitions lists the events of a roll out, a canary step with its share, and checks that their times never go back.
func transitions(t *testing.T, ro *apitypes.Rollout) []string {
	t.Helper()
	out := make([]string, 0, len(ro.Transitions))
	for i, tr := range ro.Transitions {
		if i > 0 && tr.At.Before(ro.Transitions[i-1].At) {
			t.Errorf("transition %d (%s) is older than the one before it", i, tr.Event)
		}
		ev := string(tr.Event)
		if tr.Event == apitypes.RolloutTrafficSplit {
			ev += " " + strings.Repeat("|", tr.Percent/10)
		}
		out = append(out, ev)
	}
	return out
}

// A blue/green deployment is recorded as it goes: written before the new container starts (the old one serving), then
// the new container's health, the switch, the drain, the soak and the old container's stop, in that order.
func TestSwitchRolloutIsRecordedAsItGoes(t *testing.T) {
	r := newRig(t, strings.Replace(shopYAML(shopOpts{}), "drain: 0s", "drain: 10ms", 1))
	old := r.serve(webRef, webV1)
	oldPort := r.state(webRef).HostPort
	var atStart *apitypes.Rollout
	r.dk.onStart = func(c *fakeContainer) {
		if c.image == webV2 {
			atStart = rolloutOf(t, r.get(c.labels[model.LabelDeployment]))
		}
	}

	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusSucceeded)
	if atStart == nil || atStart.Traffic.To != apitypes.TrafficPrevious || atStart.Previous == nil || atStart.Previous.State != apitypes.SlotServing || atStart.New.State != apitypes.SlotPending {
		t.Fatalf("the record before the new container started: %+v", atStart)
	}

	ro := rolloutOf(t, d)
	want := []string{"new_started", "new_healthy", "traffic_new", "drain_started", "drain_ended", "soak_started", "soak_passed", "previous_stopped"}
	if got := transitions(t, ro); !slices.Equal(got, want) {
		t.Fatalf("transitions %v, want %v", got, want)
	}
	st := r.state(webRef)
	if ro.Strategy != apitypes.RolloutSwitch || ro.Order != apitypes.RolloutStartFirst || !ro.Routed {
		t.Errorf("strategy %s, order %s, routed %v", ro.Strategy, ro.Order, ro.Routed)
	}
	if p := ro.Previous; p.Container != old || p.Version != webV1 || p.HostPort != oldPort || p.State != apitypes.SlotStopped {
		t.Errorf("previous slot %+v", p)
	}
	if n := ro.New; n.Container != st.Container || n.Version != webV2 || n.HostPort != st.HostPort || n.HostPort == oldPort || n.State != apitypes.SlotServing {
		t.Errorf("new slot %+v (state %+v)", n, st)
	}
	if ro.Traffic.To != apitypes.TrafficNew || ro.Traffic.Percent != 100 {
		t.Errorf("traffic %+v", ro.Traffic)
	}
	if h := ro.Health; h == nil || h.Status != apitypes.RolloutPassed || h.FinishedAt == nil || len(h.Checks) != 1 || h.Checks[0].Status != apitypes.RolloutPassed || h.Checks[0].Attempts == 0 {
		t.Errorf("health %+v", ro.Health)
	}
	if dr := ro.Drain; dr == nil || dr.Status != apitypes.RolloutPassed || dr.DurationSeconds != 0.01 || dr.StartedAt == nil || dr.FinishedAt == nil {
		t.Errorf("drain %+v", ro.Drain)
	}
	if s := ro.Soak; s == nil || s.Status != apitypes.RolloutPassed || s.DurationSeconds != 0.03 || s.Percent != 100 || s.Rounds == 0 || s.StartedAt == nil || s.FinishedAt == nil ||
		len(s.Checks) != 1 || s.Checks[0].Name != "container" || s.Checks[0].Status != apitypes.RolloutPassed {
		t.Errorf("soak %+v", ro.Soak)
	}
	if len(ro.Canary) != 0 {
		t.Errorf("canary %+v", ro.Canary)
	}
}

// A replacement that stops first records the gap: nothing serves from the stop of the old container to the switch to the
// new one.
func TestReplaceRolloutRecordsTheGap(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	old := r.serve(workerRef, workerV1)

	d := r.deploy(workerRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusSucceeded)
	ro := rolloutOf(t, d)
	want := []string{"previous_stopped", "traffic_none", "new_started", "new_healthy", "traffic_new"}
	if got := transitions(t, ro); !slices.Equal(got, want) {
		t.Fatalf("transitions %v, want %v", got, want)
	}
	if ro.Strategy != apitypes.RolloutReplace || ro.Order != apitypes.RolloutStopFirst || ro.Routed {
		t.Errorf("strategy %s, order %s, routed %v", ro.Strategy, ro.Order, ro.Routed)
	}
	if ro.Previous == nil || ro.Previous.Container != old || ro.Previous.State != apitypes.SlotStopped || ro.New.Container != "shop-worker" || ro.New.State != apitypes.SlotServing {
		t.Errorf("slots %+v / %+v", ro.Previous, ro.New)
	}
	if ro.Drain != nil || ro.Soak != nil || ro.Traffic.To != apitypes.TrafficNew {
		t.Errorf("drain %+v, soak %+v, traffic %+v", ro.Drain, ro.Soak, ro.Traffic)
	}
}

// A soak that fails sends the traffic back: the record says why, and that the previous version serves again.
func TestSoakFailureRolloutGoesBack(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.serve(webRef, webV1)
	r.dk.onStart = func(c *fakeContainer) { c.crashAfter = 2 }

	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusRolledBack)
	ro := rolloutOf(t, d)
	want := []string{"new_started", "new_healthy", "traffic_new", "soak_started", "soak_failed", "new_failed", "traffic_previous", "new_removed"}
	if got := transitions(t, ro); !slices.Equal(got, want) {
		t.Fatalf("transitions %v, want %v", got, want)
	}
	if ro.Traffic.To != apitypes.TrafficPrevious || ro.Traffic.Percent != 0 || ro.Previous.State != apitypes.SlotServing || ro.New.State != apitypes.SlotFailed {
		t.Errorf("traffic %+v, previous %+v, new %+v", ro.Traffic, ro.Previous, ro.New)
	}
	if s := ro.Soak; s.Status != apitypes.RolloutFailed || !strings.Contains(s.Error, "exited") || s.Checks[0].Status != apitypes.RolloutFailed {
		t.Errorf("soak %+v", s)
	}
	if nf := ro.Transitions[5]; !strings.Contains(nf.Detail, "exited") {
		t.Errorf("the failure says %q", nf.Detail)
	}
}

// A canary is planned up front, each step recorded with its share as the proxy takes it.
func TestCanaryRolloutRecordsEachShare(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webRun: "      canary: {steps: [10, 50], hold: 10ms}\n"}))
	r.serve(webRef, webV1)

	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusSucceeded)
	ro := rolloutOf(t, d)
	want := []string{"new_started", "new_healthy", "traffic_split |", "traffic_split |||||", "traffic_new", "soak_started", "soak_passed", "previous_stopped"}
	if got := transitions(t, ro); !slices.Equal(got, want) {
		t.Fatalf("transitions %v, want %v", got, want)
	}
	if len(ro.Canary) != 2 || ro.Canary[0].Percent != 10 || ro.Canary[1].Percent != 50 {
		t.Fatalf("canary %+v", ro.Canary)
	}
	for _, w := range ro.Canary {
		if w.Status != apitypes.RolloutPassed || w.Rounds == 0 || w.DurationSeconds != 0.01 {
			t.Errorf("canary step %+v", w)
		}
	}
}

// A canary that fails at its first step leaves the next one never started and every visitor back on the previous version.
func TestCanaryFailureRolloutGoesBack(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{webRun: "      canary: {steps: [10, 50], hold: 10ms}\n"}))
	r.serve(webRef, webV1)
	r.dk.onStart = func(c *fakeContainer) { c.crashAfter = 2 }

	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusRolledBack)
	ro := rolloutOf(t, d)
	want := []string{"new_started", "new_healthy", "traffic_split |", "new_failed", "traffic_previous", "new_removed"}
	if got := transitions(t, ro); !slices.Equal(got, want) {
		t.Fatalf("transitions %v, want %v", got, want)
	}
	if ro.Canary[0].Status != apitypes.RolloutFailed || ro.Canary[1].Status != apitypes.RolloutPending || ro.Soak.Status != apitypes.RolloutPending {
		t.Errorf("canary %+v, soak %+v", ro.Canary, ro.Soak)
	}
	if ro.Traffic.To != apitypes.TrafficPrevious || ro.Previous.State != apitypes.SlotServing {
		t.Errorf("traffic %+v, previous %+v", ro.Traffic, ro.Previous)
	}
}

// The progress of a check (a look every millisecond here) is not written at every look: only the transitions and, at
// most every rolloutEvery, the progress reach the record and the stream.
func TestRolloutProgressIsBounded(t *testing.T) {
	r := newRig(t, strings.Replace(shopYAML(shopOpts{}), "none: true, stable_after: 0s", "docker: true", 1))
	r.serve(webRef, webV1)
	// The image's HEALTHCHECK says starting for a while, then healthy.
	r.dk.onStart = func(c *fakeContainer) {
		c.health = "starting"
		time.AfterFunc(150*time.Millisecond, func() {
			r.dk.mu.Lock()
			defer r.dk.mu.Unlock()
			c.health = "healthy"
		})
	}

	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusSucceeded)
	ro := rolloutOf(t, d)
	if ro.Health.Checks[0].Attempts < 20 {
		t.Fatalf("the container was looked at %d times; the test needs many looks", ro.Health.Checks[0].Attempts)
	}
	evs, err := r.st.EventsAfter(t.Context(), 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	updates := 0
	for _, e := range evs {
		if e.DeploymentID == d.ID && e.Type == string(apitypes.EventDeploymentUpdated) {
			updates++
		}
	}
	// One when it starts, one when the roll out begins, one per transition, and a little progress.
	if limit := 2 + len(ro.Transitions) + 2; updates > limit {
		t.Errorf("%d updates for %d transitions and %d looks", updates, len(ro.Transitions), ro.Health.Checks[0].Attempts)
	}
}
