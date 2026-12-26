package store

import (
	"slices"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

func count(t *testing.T, s *Store, q string, args ...any) int {
	t.Helper()
	var n int
	if err := s.db.QueryRow(q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func remaining(t *testing.T, s *Store, f DeploymentFilter) []string {
	t.Helper()
	page, err := s.ListDeployments(ctx, f, "", 100)
	if err != nil {
		t.Fatal(err)
	}
	got := ids(page.Items)
	slices.Sort(got)
	return got
}

func TestPruneKeepsTheNewestDeploymentsPerReferenceAndWhatMustSurvive(t *testing.T) {
	s := open(t)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	ranAt := func(id string, status string, m int) { ran(t, s, newDep(id, web, at(m)), status) }

	ranAt("w1", StatusSucceeded, 1) // the newest success: survives whatever its age
	ranAt("w2", StatusFailed, 2)
	ranAt("w3", StatusFailed, 3)
	// w3 has a step, a log line; w4 a gate that was refused.
	must(t, s.BeginStep(ctx, "w3", StepBuild, at(3)))
	must(t, s.AddEvent(ctx, "w3", "error", "boom", at(3)))
	must(t, s.CreateDeployment(ctx, newDep("w4", web, at(4))))
	must(t, s.RequestApproval(ctx, "w4", model.Approvals{Needed: 1, Self: true}, at(4)))
	mustDecide(t, s, ctx, "w4", DecisionRejected, "bob", at(4))
	ranAt("w5", StatusRolledBack, 5)
	ranAt("w6", StatusRunning, 6)
	must(t, s.CreateDeployment(ctx, newDep("w7", web, at(7)))) // pending

	// Another reference with two successes then three failures; another still, below the limit.
	for i, st := range []string{StatusSucceeded, StatusSucceeded, StatusFailed, StatusFailed, StatusFailed} {
		ran(t, s, newDep([]string{"s1", "s2", "f1", "f2", "f3"}[i], webS, at(10+i)), st)
	}
	ran(t, s, newDep("a1", api, at(1)), StatusFailed)

	// An old running deployment, older than everything: the age rule must not take it.
	ran(t, s, newDep("old-run", webS, at(-60)), StatusRunning)

	res, err := s.Prune(ctx, RetentionPolicy{Deployments: 2}, at(100))
	if err != nil {
		t.Fatal(err)
	}
	if got, want := remaining(t, s, DeploymentFilter{Env: "production", Service: "web"}), []string{"w1", "w6", "w7"}; !slices.Equal(got, want) {
		t.Errorf("web: got %v, want %v (the two newest, the newest success, and nothing in flight is lost)", got, want)
	}
	if got, want := remaining(t, s, DeploymentFilter{Env: "staging"}), []string{"f2", "f3", "old-run", "s2"}; !slices.Equal(got, want) {
		t.Errorf("staging: got %v, want %v", got, want)
	}
	if got := remaining(t, s, DeploymentFilter{Service: "api"}); !slices.Equal(got, []string{"a1"}) {
		t.Errorf("a reference under the limit loses nothing: %v", got)
	}
	// w2 w3 w4 w5 on web; s1 and f1 on staging.
	if res.Deployments != 6 {
		t.Errorf("deleted %d deployments, want 6", res.Deployments)
	}
	for table, left := range map[string]int{"deployment_steps": 0, "approvals": 0} {
		if n := count(t, s, `SELECT COUNT(*) FROM `+table); n != left {
			t.Errorf("%s of deleted deployments go with them: %d left", table, n)
		}
	}
	if n := count(t, s, `SELECT COUNT(*) FROM deployment_events`); n != 0 {
		t.Errorf("the log goes with its deployment: %d lines left", n)
	}
}

func TestPruneNeverDeletesTheOnlyDeploymentOfAReferenceThatServes(t *testing.T) {
	s := open(t)
	ran(t, s, newDep("ok", web, t0), StatusSucceeded)
	for i := range 5 {
		ran(t, s, newDep("bad"+string(rune('a'+i)), web, t0.Add(time.Duration(i+1)*time.Minute)), StatusFailed)
	}
	if _, err := s.Prune(ctx, RetentionPolicy{Deployments: 1}, t0.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	got := remaining(t, s, DeploymentFilter{})
	if !slices.Equal(got, []string{"bade", "ok"}) {
		t.Errorf("the newest failure and the newest success remain: %v", got)
	}
	if list, _ := s.Succeeded(ctx, web, 5); len(list) != 1 || list[0].ID != "ok" {
		t.Errorf("a rollback still has what to go back to: %v", ids(list))
	}
}

func TestPruneDropsOldLogLinesButNotThoseOfAnUnfinishedDeployment(t *testing.T) {
	s := open(t)
	ran(t, s, newDep("done", web, t0), StatusFailed)
	ran(t, s, newDep("live", api, t0), StatusRunning)
	must(t, s.CreateDeployment(ctx, newDep("wait", webS, t0)))
	for _, id := range []string{"done", "live", "wait"} {
		must(t, s.AddEvent(ctx, id, "info", "old", t0))
		must(t, s.AddEvent(ctx, id, "info", "recent", t0.Add(50*time.Minute)))
	}
	must(t, s.CreateJobRun(ctx, JobRun{ID: "old-run", Ref: backup, Trigger: "schedule", Status: JobSucceeded, StartedAt: t0}))
	must(t, s.CreateJobRun(ctx, JobRun{ID: "stuck", Ref: backup, Trigger: "schedule", Status: JobRunning, StartedAt: t0}))
	must(t, s.CreateJobRun(ctx, JobRun{ID: "new-run", Ref: backup, Trigger: "schedule", Status: JobSucceeded, StartedAt: t0.Add(50 * time.Minute)}))

	res, err := s.Prune(ctx, RetentionPolicy{Logs: 30 * time.Minute}, t0.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if res.Events != 1 || res.JobRuns != 1 {
		t.Errorf("one old line and one old run go: %+v", res)
	}
	for id, want := range map[string]int{"done": 1, "live": 2, "wait": 2} {
		if evs, _ := s.Events(ctx, id, 0); len(evs) != want {
			t.Errorf("%s keeps %d lines, has %d", id, want, len(evs))
		}
	}
	if running, _ := s.RunningJobRuns(ctx); len(running) != 1 {
		t.Errorf("a run that never finished stays: %+v", running)
	}
	if n := count(t, s, `SELECT COUNT(*) FROM deployments`); n != 3 {
		t.Errorf("the deployments themselves are the count's business: %d", n)
	}
}

func TestPruneDropsOldStatsHostStatsAndServerEvents(t *testing.T) {
	s := open(t)
	must(t, s.AddStats(ctx, []StatSample{sample(0, web, "c", 1, 1), sample(time.Hour, web, "c", 2, 2)}))
	for _, d := range []time.Duration{0, time.Hour, 2 * time.Hour} {
		must(t, s.AddHostSample(ctx, HostSample{Time: t0.Add(d), Load: fp(1), DiskTotal: 100, DiskFree: 25}))
	}
	for _, d := range []time.Duration{0, time.Hour} {
		if _, err := s.AddServerEvent(ctx, ServerEvent{Type: "x", Time: t0.Add(d)}); err != nil {
			t.Fatal(err)
		}
	}
	res, err := s.Prune(ctx, RetentionPolicy{Stats: 90 * time.Minute, ServerEvents: 90 * time.Minute}, t0.Add(2*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if res.Stats != 1 || res.HostStats != 1 || res.ServerEvents != 1 {
		t.Errorf("%+v", res)
	}
	pts, _ := s.StatsHistory(ctx, "c", t0, time.Second)
	if len(pts) != 1 || pts[0].CPUPercent != 2 {
		t.Errorf("only the newer sample must remain: %+v", pts)
	}
	host, _ := s.HostHistory(ctx, t0, time.Second)
	if len(host) != 2 || *host[0].DiskPct != 75 {
		t.Errorf("only the first host sample goes: %+v", host)
	}
	if evs, _ := s.EventsAfter(ctx, 0, 10); len(evs) != 1 || !evs[0].Time.Equal(t0.Add(time.Hour)) {
		t.Errorf("%+v", evs)
	}
}

func TestAZeroPolicyPrunesNothing(t *testing.T) {
	s := open(t)
	ran(t, s, newDep("a", web, t0), StatusFailed)
	ran(t, s, newDep("b", web, t0.Add(time.Minute)), StatusFailed)
	must(t, s.AddEvent(ctx, "a", "info", "x", t0))
	must(t, s.AddStats(ctx, []StatSample{sample(0, web, "c", 1, 1)}))
	res, err := s.Prune(ctx, RetentionPolicy{}, t0.Add(1000*time.Hour))
	if err != nil || res != (PruneResult{}) {
		t.Errorf("%+v %v", res, err)
	}
	if n := count(t, s, `SELECT COUNT(*) FROM deployments`) + count(t, s, `SELECT COUNT(*) FROM deployment_events`) + count(t, s, `SELECT COUNT(*) FROM stats`); n != 4 {
		t.Errorf("%d rows left", n)
	}
}

func TestTableSizesReportRowsAndBytesLargestFirst(t *testing.T) {
	s := open(t)
	for i := range 20 {
		ran(t, s, newDep("d"+string(rune('a'+i)), web, t0.Add(time.Duration(i)*time.Second)), StatusSucceeded)
	}
	must(t, s.AddEvent(ctx, "da", "info", "x", t0))
	sizes, err := s.TableSizes(ctx)
	if err != nil {
		t.Fatal(err)
	}
	by := map[string]TableSize{}
	for i, sz := range sizes {
		by[sz.Name] = sz
		if i > 0 && sz.Bytes > sizes[i-1].Bytes {
			t.Errorf("largest first: %v", sizes)
		}
		if sz.Bytes <= 0 {
			t.Errorf("%s takes room even when empty: %+v", sz.Name, sz)
		}
	}
	if by["deployments"].Rows != 20 || by["deployment_events"].Rows != 1 || by["stats"].Rows != 0 {
		t.Errorf("row counts: %+v", sizes)
	}
	if _, ok := by["sqlite_sequence"]; ok {
		t.Error("the engine's own tables are not the agent's")
	}
	for _, name := range []string{"deployments", "environments", "server_events", "idempotency", "approvals"} {
		if _, ok := by[name]; !ok {
			t.Errorf("%s is missing from %v", name, sizes)
		}
	}
}
