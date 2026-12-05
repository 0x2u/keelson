package notify

import (
	"context"
	"testing"
	"time"
)

// trafficRun drives a monitor over a sequence of windows, one check a minute, and returns the events it sent.
func trafficRun(t *testing.T, windows [][]TrafficCount) []Event {
	t.Helper()
	var sent []Event
	i := 0
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	m := NewTrafficMonitor(
		func(context.Context, time.Time) ([]TrafficCount, error) { return windows[i], nil },
		func(e Event) { sent = append(sent, e) },
		func() (int, int, time.Duration) { return 5, 20, 10 * time.Minute },
		nil,
	)
	m.now = func() time.Time { return now }
	for i = range windows {
		m.Check(context.Background())
		now = now.Add(time.Minute)
	}
	return sent
}

func types(events []Event) []string {
	out := make([]string, len(events))
	for i, e := range events {
		out[i] = e.Type + " " + e.Severity
	}
	return out
}

func TestTrafficMonitorAlertsOnceAndRecoversBelowHalfTheThreshold(t *testing.T) {
	h := func(req, errs int64) []TrafficCount {
		return []TrafficCount{{Host: "shop.example", Requests: req, Errors: errs}}
	}
	got := types(trafficRun(t, [][]TrafficCount{
		h(100, 2),  // 2%: fine
		h(100, 6),  // 6%: raised
		h(100, 7),  // still raised: no second alert
		h(100, 4),  // 4%: under the threshold but above half of it, stays raised
		h(100, 2),  // 2%: recovered
		h(10, 9),   // too few requests to judge
		h(100, 60), // 60%: raised again, but within the cooldown of the last alert: held back
	}))
	want := []string{EventTrafficErrors + " " + SeverityWarning, EventTrafficRecovered + " " + SeverityInfo}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("events = %v, want %v", got, want)
	}
}

func TestTrafficMonitorIsCriticalWhenMostRequestsFailAndRecoversWhenAHostGoesQuiet(t *testing.T) {
	got := types(trafficRun(t, [][]TrafficCount{
		{{Host: "api.example", Requests: 40, Errors: 30}, {Host: "", Requests: 500, Errors: 500}},
		{}, // nothing served over the window
	}))
	want := []string{EventTrafficErrors + " " + SeverityCritical, EventTrafficRecovered + " " + SeverityInfo}
	if len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("events = %v, want %v (the requests of no route never alert)", got, want)
	}
}
