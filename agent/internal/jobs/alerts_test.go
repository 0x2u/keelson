package jobs

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// failingRig is a rig whose job "j" fails until its runner stops returning an error.
func failingRig(t *testing.T, j model.Job) *rig {
	t.Helper()
	if len(j.Host) == 0 && j.HTTP == nil && j.Run == nil {
		j.Action = host("false")
	}
	r := newRig(t, instance("j", j))
	r.runner.err = errors.New("exit status 1")
	return r
}

// A job.failed that Telegram never got must not mean silence until the job succeeds: it is tried again at a later failed
// run, but not at every minute of an outage.
func TestAFailureAlertThatDidNotGetThroughIsSentAgain(t *testing.T) {
	r := failingRig(t, model.Job{})
	r.ev.undelivered = true
	r.run("j")
	r.run("j") // seconds later: not again
	if got := r.ev.types(); got != "job.failed:j" {
		t.Fatalf("one attempt, then wait: %s", got)
	}
	r.now = r.now.Add(20 * time.Minute)
	r.run("j")
	if got := r.ev.types(); got != "job.failed:j,job.failed:j" {
		t.Fatalf("an alert that did not arrive is tried again at a later failure: %s", got)
	}
	r.ev.undelivered = false
	r.now = r.now.Add(20 * time.Minute)
	r.run("j") // this one arrives
	r.now = r.now.Add(20 * time.Minute)
	r.run("j") // delivered: now only the realert interval counts
	if n := strings.Count(r.ev.types(), "job.failed"); n != 3 {
		t.Fatalf("once it arrived, no more until realert_after: %s", r.ev.types())
	}
}

func TestAContinuingStreakIsRepeatedEveryRealertAfterAndNotBeforeAndNeverWithZero(t *testing.T) {
	day := 24 * time.Hour
	for name, tc := range map[string]struct {
		realert *model.Duration
		want    int
	}{
		"default 24h": {nil, 2},
		"never":       {model.D(0), 1},
		"1h":          {model.D(time.Hour), 3},
	} {
		t.Run(name, func(t *testing.T) {
			r := failingRig(t, model.Job{RealertAfter: tc.realert})
			r.run("j")
			r.now = r.now.Add(90 * time.Minute)
			r.run("j")
			r.now = r.now.Add(day)
			r.run("j")
			if n := strings.Count(r.ev.types(), "job.failed"); n != tc.want {
				t.Errorf("%d alerts, want %d: %s", n, tc.want, r.ev.types())
			}
		})
	}
}

func TestTheAlertSaysHowManyRunsFailedAndRecoveryEndsTheStreak(t *testing.T) {
	r := failingRig(t, model.Job{AlertAfter: new(2)})
	r.run("j")
	r.run("j")
	r.ev.mu.Lock()
	msg := r.ev.all[0].Message
	r.ev.mu.Unlock()
	if !strings.Contains(msg, "2 failed runs in a row") {
		t.Errorf("message: %q", msg)
	}
	if _, still := r.s.alertOf(ref("j")); !still {
		t.Fatal("the alert of the streak is remembered")
	}
	r.st.CreateJobRun(context.Background(), store.JobRun{ID: "ok", Ref: ref("j"), Trigger: TriggerManual, Status: store.JobRunning, StartedAt: r.now.Add(time.Second)})
	r.st.FinishJobRun(context.Background(), "ok", store.JobSucceeded, "", "", r.now.Add(2*time.Second))
	r.s.report(r.s.entries[ref("j")], store.JobSucceeded, "", "")
	if _, still := r.s.alertOf(ref("j")); still {
		t.Error("a success ends the streak")
	}
}

func TestFailureAlertsFireOncePerStreakAndRecoveryIsAnnounced(t *testing.T) {
	r := failingRig(t, model.Job{AlertAfter: new(2)})

	r.run("j") // failure 1: under the threshold
	if r.ev.types() != "" {
		t.Fatalf("one failure must not alert with alert_after 2: %s", r.ev.types())
	}
	r.run("j") // failure 2: reaches it
	r.run("j") // failure 3: the streak goes on, no repeat
	if r.ev.types() != "job.failed:j" {
		t.Fatalf("want one alert for the streak, got %s", r.ev.types())
	}
	r.runner.err = nil
	r.run("j")
	if r.ev.types() != "job.failed:j,job.recovered:j" {
		t.Fatalf("recovery must be announced, got %s", r.ev.types())
	}
	r.run("j")
	if len(strings.Split(r.ev.types(), ",")) != 2 {
		t.Error("staying healthy must not announce again")
	}
}

func TestRecoveryIsSilentWhenNoAlertWasSent(t *testing.T) {
	r := failingRig(t, model.Job{AlertAfter: new(3)})
	r.run("j")
	r.run("j")
	r.runner.err = nil
	r.run("j")
	if r.ev.types() != "" {
		t.Errorf("a failure that never alerted must not announce a recovery: %s", r.ev.types())
	}
}

func TestTheFailureAlertCarriesTheReasonTheRefAndTheLastOutputLine(t *testing.T) {
	r := failingRig(t, model.Job{})
	r.runner.out = "starting\npg_dump: connection refused\n"
	r.run("j")
	r.ev.mu.Lock()
	defer r.ev.mu.Unlock()
	e := r.ev.all[0]
	if e.Type != "job.failed" || e.Ref != ref("j") || !strings.Contains(e.Message, "exit status 1") || !strings.Contains(e.Message, "pg_dump: connection refused") {
		t.Errorf("got %+v", e)
	}
}

// An error page is for the run's output, not for a chat.
func TestAnHTTPFailureAlertCarriesNoResponseBody(t *testing.T) {
	r := failingRig(t, model.Job{Action: httpAction("https://shop.example/cron")})
	r.runner.out = "<html>Internal error: DATABASE_URL=postgres://u:pw@db/x</html>"
	r.runner.err = errors.New("HTTP 500")
	run := r.run("j")
	if !strings.Contains(run.Output, "DATABASE_URL") {
		t.Fatalf("the run keeps the body: %q", run.Output)
	}
	r.ev.mu.Lock()
	defer r.ev.mu.Unlock()
	if m := r.ev.all[0].Message; strings.Contains(m, "DATABASE_URL") || !strings.Contains(m, "HTTP 500") {
		t.Errorf("the alert says the status, not the body: %q", m)
	}
}

func scheduledRun(r *rig, job string, at time.Time) {
	ctx := context.Background()
	id := store.NewID()
	r.st.CreateJobRun(ctx, store.JobRun{ID: id, Ref: ref(job), Trigger: TriggerSchedule, Status: store.JobRunning, StartedAt: at})
	r.st.FinishJobRun(ctx, id, store.JobSucceeded, "", "", at.Add(time.Second))
}

// The agent (or the server) was down over a scheduled time: nothing ran, and nothing said so.
func TestScheduledRunsMissedWhileTheAgentWasDownAreRecordedAndAlertedOnce(t *testing.T) {
	r := newRig(t, instance("backup", model.Job{Schedule: "30 3 * * *", Action: host("true")}))
	scheduledRun(r, "backup", time.Date(2026, 10, 15, 3, 30, 0, 0, time.UTC)) // the last night it ran
	r.now = time.Date(2026, 10, 18, 12, 0, 0, 0, time.UTC)                    // 16, 17 and 18 at 03:30 did not

	r.s.noteMissed(r.now)
	if got := r.ev.types(); got != "job.missed:backup" {
		t.Fatalf("one event for the whole outage: %s", got)
	}
	r.ev.mu.Lock()
	msg := r.ev.all[0].Title + " " + r.ev.all[0].Message
	r.ev.mu.Unlock()
	if !strings.Contains(msg, "missed 3 run(s)") || !strings.Contains(msg, "2026-10-16 03:30") {
		t.Errorf("the event says how many and since when: %q", msg)
	}
	runs := r.runs("backup")
	if runs[0].Status != store.JobMissed || !strings.Contains(runs[0].Detail, "3 scheduled run(s)") {
		t.Errorf("the run list shows it: %+v", runs[0])
	}
	r.s.noteMissed(r.now) // the next start: those are accounted for
	if got := r.ev.types(); got != "job.missed:backup" {
		t.Errorf("a miss is reported once: %s", got)
	}
}

func TestMissedRunsAreNotInventedForNewPausedOrManuallyRunJobs(t *testing.T) {
	r := newRig(t,
		instance("new", model.Job{Schedule: "30 3 * * *", Action: host("true")}),
		instance("paused", model.Job{Schedule: "30 3 * * *", Paused: true, Action: host("true")}),
		instance("manual", model.Job{Schedule: "30 3 * * *", Action: host("true")}),
		instance("old", model.Job{Schedule: "30 3 * * *", Action: host("true")}),
	)
	scheduledRun(r, "paused", time.Date(2026, 10, 1, 3, 30, 0, 0, time.UTC))
	r.st.CreateJobRun(context.Background(), store.JobRun{ID: "m", Ref: ref("manual"), Trigger: TriggerManual, Status: store.JobSucceeded, StartedAt: time.Date(2026, 10, 1, 3, 30, 0, 0, time.UTC)})
	scheduledRun(r, "old", time.Date(2026, 9, 1, 3, 30, 0, 0, time.UTC))
	r.now = time.Date(2026, 10, 18, 12, 0, 0, 0, time.UTC)
	r.s.noteMissed(r.now)
	if got := r.ev.types(); got != "job.missed:old" {
		t.Errorf("only a job that ran on schedule before can have missed something, and only within a week: %s", got)
	}
	r.ev.mu.Lock()
	title := r.ev.all[0].Title
	r.ev.mu.Unlock()
	if !strings.Contains(title, "missed 7 run(s)") { // the nights of the 12th to the 18th: the ones older than a week are not counted
		t.Errorf("only the last week counts: %q", title)
	}
}

func TestCatchUpRunsAMissedJobOnceLate(t *testing.T) {
	r := newRig(t, instance("backup", model.Job{Schedule: "30 3 * * *", CatchUp: true, Action: host("true")}))
	scheduledRun(r, "backup", time.Date(2026, 10, 15, 3, 30, 0, 0, time.UTC))
	r.now = time.Date(2026, 10, 18, 12, 0, 0, 0, time.UTC)
	r.s.noteMissed(r.now)
	r.s.Shutdown(5 * time.Second)
	var late int
	for _, run := range r.runs("backup") {
		if run.Trigger == TriggerCatchUp && run.Status == store.JobSucceeded {
			late++
		}
	}
	if late != 1 {
		t.Errorf("one late run, not one per missed night: %+v", r.runs("backup"))
	}
}

func TestAMissedRunDoesNotBreakAFailureStreak(t *testing.T) {
	runs := []store.JobRun{{Status: store.JobFailed}, {Status: store.JobMissed}, {Status: store.JobSkipped}, {Status: store.JobFailed}, {Status: store.JobSucceeded}}
	if got := failureStreak(runs); got != 2 {
		t.Errorf("a miss is not a success: %d", got)
	}
}
