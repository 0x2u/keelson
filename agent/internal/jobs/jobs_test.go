package jobs

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/steps"
	"github.com/0x2u/keelson/agent/internal/store"
)

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

// fakeRunner records the requests it is given and plays a scripted outcome.
type fakeRunner struct {
	mu   sync.Mutex
	reqs []steps.Request
	out  string
	err  error
	// hold, when set, makes Run block until it is closed or the context ends.
	hold chan struct{}
}

func (f *fakeRunner) Run(ctx context.Context, req steps.Request, out io.Writer) error {
	f.mu.Lock()
	f.reqs = append(f.reqs, req)
	hold, err, text := f.hold, f.err, f.out
	f.mu.Unlock()
	if hold != nil {
		select {
		case <-hold:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	io.WriteString(out, text)
	return err
}

func (f *fakeRunner) requests() []steps.Request {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]steps.Request(nil), f.reqs...)
}

// fakeEnv resolves variables by service and secrets by name.
type fakeEnv struct {
	vars    map[model.Ref]map[string]string
	secrets map[string]string
	err     error
}

func (f *fakeEnv) For(_ context.Context, ref model.Ref) (map[string]string, error) {
	if f.err != nil {
		return nil, f.err
	}
	out := map[string]string{}
	for k, v := range f.vars[ref] {
		out[k] = v
	}
	return out, nil
}

func (f *fakeEnv) Secret(_ context.Context, _ model.Ref, name string) (string, error) {
	if v, ok := f.secrets[name]; ok {
		return v, nil
	}
	return "", errors.New("no such secret")
}

func (f *fakeEnv) Networks(context.Context, model.Ref) (string, []string, error) {
	return "keelson-net-shop", []string{"other"}, nil
}

type events struct {
	mu  sync.Mutex
	all []notify.Event
	// undelivered makes Done report that no channel got the event.
	undelivered bool
}

func (e *events) Emit(ev notify.Event) {
	e.mu.Lock()
	e.all = append(e.all, ev)
	fail := e.undelivered
	e.mu.Unlock()
	if ev.Done != nil {
		ev.Done(!fail)
	}
}

func (e *events) types() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	var out []string
	for _, ev := range e.all {
		out = append(out, ev.Type+":"+ev.Ref.Service)
	}
	return strings.Join(out, ",")
}

type fakeBackups struct {
	mu  sync.Mutex
	ran []model.Ref
	out []string
	err error
}

func (f *fakeBackups) Backup(_ context.Context, ref model.Ref, out func(string)) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ran = append(f.ran, ref)
	for _, l := range f.out {
		out(l)
	}
	return f.err
}

type rig struct {
	t       *testing.T
	s       *Scheduler
	st      *store.Store
	runner  *fakeRunner
	env     *fakeEnv
	backups *fakeBackups
	ev      *events
	now     time.Time
}

func ref(name string) model.Ref { return model.Of("shop", name, "production") }

// instance wraps a job in the instance the model would produce for it.
func instance(name string, j model.Job) model.Instance {
	if j.Timeout == nil {
		j.Timeout = model.D(10 * time.Second)
	}
	if j.AlertAfter == nil {
		j.AlertAfter = new(1)
	}
	if j.Schedule == "" {
		j.Schedule = "* * * * *"
	}
	j.Kind = "job"
	return model.Instance{
		Ref: ref(name), Project: &model.Project{Name: "shop"}, Env: &model.Env{Name: "production", Enabled: true},
		Service: &model.Service{Name: name, Kind: "job", Spec: &j},
	}
}

func host(args ...string) model.Action { return model.Action{Host: args} }

func httpAction(url string) model.Action { return model.Action{HTTP: &model.HTTPAction{URL: url}} }

func newRig(t *testing.T, instances ...model.Instance) *rig {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	r := &rig{t: t, st: st, runner: &fakeRunner{}, env: &fakeEnv{vars: map[model.Ref]map[string]string{}, secrets: map[string]string{}},
		backups: &fakeBackups{}, ev: &events{}, now: time.Date(2026, 10, 18, 12, 0, 0, 0, time.UTC)}
	r.s = New(st, r.runner, r.env, r.backups, r.ev, quiet)
	r.s.now = func() time.Time { return r.now }
	r.s.Reload(instances)
	return r
}

// run runs a job by hand and waits for the run to end. Each run starts a second after the previous one: the store orders
// runs by their start.
func (r *rig) run(name string) store.JobRun {
	r.t.Helper()
	r.now = r.now.Add(time.Second)
	id, done, err := r.s.Run(context.Background(), ref(name), TriggerManual)
	if err != nil {
		r.t.Fatalf("Run(%s): %v", name, err)
	}
	<-done
	run, err := r.st.GetJobRun(context.Background(), id)
	if err != nil {
		r.t.Fatal(err)
	}
	return run
}

func (r *rig) runs(name string) []store.JobRun {
	r.t.Helper()
	page, err := r.st.JobRuns(context.Background(), ref(name), "", 100)
	if err != nil {
		r.t.Fatal(err)
	}
	return page.Items
}

// --- what is handed to the runner ------------------------------------------

func TestAJobGoesThroughTheRunnerWithItsActionItsEnvironmentAndItsTimeout(t *testing.T) {
	j := model.Job{Action: host("/bin/backup", "--all"), Timeout: model.D(3 * time.Second), Retry: &model.Retry{Attempts: 2}, Common: model.Common{Secrets: []string{"TOKEN"}}}
	r := newRig(t, instance("nightly", j))
	r.env.vars[ref("nightly")] = map[string]string{"TOKEN": "abc", "MODE": "full"}
	r.runner.out = "done\n"

	run := r.run("nightly")
	if run.Status != store.JobSucceeded || run.Output != "done" || run.Trigger != TriggerManual || run.Ref != ref("nightly") {
		t.Fatalf("unexpected run: %+v", run)
	}
	got := r.runner.requests()
	if len(got) != 1 {
		t.Fatalf("%d requests", len(got))
	}
	req := got[0]
	if req.Ref != ref("nightly") || req.Deployment != run.ID || strings.Join(req.Step.Host, " ") != "/bin/backup --all" ||
		req.Step.Timeout == nil || req.Step.Timeout.Std() != 3*time.Second || req.Step.Retry == nil || req.Step.Retry.Attempts != 2 ||
		len(req.Step.Secrets) != 1 || req.Step.Secrets[0] != "TOKEN" {
		t.Errorf("unexpected request: %+v", req)
	}
	if req.Env["TOKEN"] != "abc" || req.Env["MODE"] != "full" || req.Env["KEELSON_JOB"] != "shop/nightly@production" {
		t.Errorf("environment: %v", req.Env)
	}
	if _, leaked := r.env.vars[ref("nightly")]["KEELSON_JOB"]; leaked {
		t.Error("the resolver's map must not be modified")
	}
}

// A job built from the source runs in the version its last deployment put in force, and not at all before the first.
func TestABuiltJobRunsInItsLastVersion(t *testing.T) {
	r := newRig(t, instance("report", model.Job{Build: &model.Build{Preset: "python"}}))
	deployed := func(version string) {
		t.Helper()
		if err := r.st.SetServiceState(context.Background(), store.ServiceState{Ref: ref("report"), Kind: "job", Version: version}, r.now); err != nil {
			t.Fatal(err)
		}
	}
	refused := func(when string) {
		t.Helper()
		if _, _, err := r.s.Run(context.Background(), ref("report"), TriggerManual); !errors.Is(err, ErrNotBuilt) {
			t.Fatalf("%s: %v, want ErrNotBuilt", when, err)
		}
		r.now = r.now.Add(2 * time.Minute)
		r.s.fireDue(r.now)
		if len(r.runs("report")) != 0 || r.ev.types() != "" {
			t.Fatalf("%s: its schedule made runs %+v and events %q", when, r.runs("report"), r.ev.types())
		}
	}
	refused("never deployed")
	deployed("20260102T030405Z-aaaaaaa")
	refused("deployed before it had a build")

	for _, version := range []string{ref("report").JobImages() + ":" + strings.Repeat("a", 40), ref("report").JobImages() + ":" + strings.Repeat("b", 40)} {
		deployed(version)
		if run := r.run("report"); run.Status != store.JobSucceeded {
			t.Fatalf("run %+v", run)
		}
		reqs := r.runner.requests()
		if req := reqs[len(reqs)-1]; req.Image != version || req.Version != version || req.Step.Run == nil || req.Network != "keelson-net-shop" {
			t.Fatalf("request %+v, want one in %s", req, version)
		}
	}
}

func TestARunJobIsHandedItsImageAndCommand(t *testing.T) {
	j := model.Job{Action: model.Action{Run: &model.RunStep{Image: model.ImageRef{Name: "node:22"}, Command: []string{"node", "reindex.js"}}}}
	r := newRig(t, instance("reindex", j))
	r.runner.out = "reindexed 120 items\n"
	run := r.run("reindex")
	req := r.runner.requests()[0]
	if run.Status != store.JobSucceeded || run.Output != "reindexed 120 items" || req.Step.Run == nil || req.Step.Run.Image.Name != "node:22" {
		t.Errorf("got %+v, %+v", run, req)
	}
	if req.Network != "keelson-net-shop" || !slices.Equal(req.ExtraNetworks, []string{"other"}) {
		t.Errorf("the job is not on the networks of its project: %q %v", req.Network, req.ExtraNetworks)
	}
	r.runner.err = errors.New("exit status 2")
	if run := r.run("reindex"); run.Status != store.JobFailed || run.Detail != "exit status 2" {
		t.Errorf("got %+v", run)
	}
}

func TestAnHTTPJobTakesItsBearerFromAProjectSecret(t *testing.T) {
	a := httpAction("https://shop.example/api/cron")
	a.HTTP.Bearer = &model.Bearer{Secret: "CRON_SECRET"}
	r := newRig(t, instance("cron", model.Job{Action: a}))
	r.env.secrets["CRON_SECRET"] = "s3cret"
	if run := r.run("cron"); run.Status != store.JobSucceeded {
		t.Fatalf("%+v", run)
	}
	if got := r.runner.requests()[0].Env["CRON_SECRET"]; got != "s3cret" {
		t.Errorf("the token travels in the environment under the secret's name: %q", got)
	}
}

func TestAnHTTPJobTakesItsBearerFromAnotherServicesVariable(t *testing.T) {
	a := httpAction("https://shop.example/api/cron")
	a.HTTP.Bearer = &model.Bearer{From: "web", Env: "CRON_TOKEN"}
	r := newRig(t, instance("cron", model.Job{Action: a}))
	r.env.vars[ref("web")] = map[string]string{"CRON_TOKEN": "from-web"}
	if run := r.run("cron"); run.Status != store.JobSucceeded {
		t.Fatalf("%+v", run)
	}
	if got := r.runner.requests()[0].Env["CRON_TOKEN"]; got != "from-web" {
		t.Errorf("got %q", got)
	}
}

func TestAMissingBearerFailsTheRunWithoutCallingTheRunner(t *testing.T) {
	a := httpAction("https://shop.example/api/cron")
	a.HTTP.Bearer = &model.Bearer{From: "web", Env: "CRON_TOKEN"}
	r := newRig(t, instance("cron", model.Job{Action: a}))
	run := r.run("cron")
	if run.Status != store.JobFailed || !strings.Contains(run.Detail, "CRON_TOKEN of web is not set") || len(r.runner.requests()) != 0 {
		t.Errorf("got %+v", run)
	}
	a2 := httpAction("https://shop.example/api/cron")
	a2.HTTP.Bearer = &model.Bearer{Secret: "NOPE"}
	r = newRig(t, instance("cron", model.Job{Action: a2}))
	if run := r.run("cron"); run.Status != store.JobFailed || !strings.Contains(run.Detail, "bearer secret NOPE") {
		t.Errorf("got %+v", run)
	}
}

func TestAnEnvironmentThatCannotBeResolvedFailsTheRun(t *testing.T) {
	r := newRig(t, instance("j", model.Job{Action: host("true")}))
	r.env.err = errors.New("secret store unreadable")
	if run := r.run("j"); run.Status != store.JobFailed || !strings.Contains(run.Detail, "secret store unreadable") || len(r.runner.requests()) != 0 {
		t.Errorf("got %+v", run)
	}
}

func TestHTTPErrorsNeverRevealTheURLToken(t *testing.T) {
	r := newRig(t, instance("cron", model.Job{Action: httpAction("https://shop.example/cron?token=hunter2&x=1")}))
	r.runner.err = errors.New(`Get "https://shop.example/cron?token=hunter2&x=1": connection refused (token=hunter2&x=1)`)
	run := r.run("cron")
	if run.Status != store.JobFailed || strings.Contains(run.Detail, "hunter2") || !strings.Contains(run.Detail, "connection refused") {
		t.Errorf("got %+v", run)
	}
	r.ev.mu.Lock()
	defer r.ev.mu.Unlock()
	if strings.Contains(r.ev.all[0].Message, "hunter2") {
		t.Errorf("the alert must not carry the token: %q", r.ev.all[0].Message)
	}
}

func TestOutputIsCutToItsTail(t *testing.T) {
	r := newRig(t, instance("chatty", model.Job{Action: host("x")}))
	var b strings.Builder
	for i := range 2000 {
		b.WriteString("line number " + string(rune('a'+i%26)) + " of the output " + strings.Repeat("0", i%7) + "\n")
	}
	b.WriteString("the last line, without a newline")
	r.runner.out = b.String()
	run := r.run("chatty")
	if run.Status != store.JobSucceeded || len(run.Output) > maxOutputKept+8 {
		t.Fatalf("status %s, %d bytes kept", run.Status, len(run.Output))
	}
	if !strings.HasSuffix(run.Output, "the last line, without a newline") {
		t.Errorf("the tail must be kept, not the head: %q", run.Output[max(0, len(run.Output)-60):])
	}
}

func TestJobsTimeOut(t *testing.T) {
	r := newRig(t, instance("stuck", model.Job{Action: host("sleep", "30"), Timeout: model.D(150 * time.Millisecond)}))
	r.runner.hold = make(chan struct{})
	started := time.Now()
	run := r.run("stuck")
	if run.Status != store.JobFailed || run.Detail != "timed out after 150ms" || time.Since(started) > 5*time.Second {
		t.Errorf("got %+v after %s", run, time.Since(started))
	}
}

// --- databases ---------------------------------------------------------------

func databaseInstance(name string, b *model.Backups) model.Instance {
	return model.Instance{
		Ref: ref(name), Project: &model.Project{Name: "shop"}, Env: &model.Env{Name: "production", Enabled: true},
		Service: &model.Service{Name: name, Kind: "database", Spec: &model.Database{Engine: "postgres", Managed: true, Backups: b}},
	}
}

func TestADatabaseBackupSectionIsScheduledAndRunsTheDatabaseBackup(t *testing.T) {
	r := newRig(t, databaseInstance("db", &model.Backups{Schedule: "0 3 * * *"}), databaseInstance("plain", nil))
	list, _ := r.s.Jobs(context.Background())
	if len(list) != 1 || list[0].Ref != ref("db") || list[0].Kind != KindBackup || list[0].Target != "backup of database db" || list[0].NextRun == nil {
		t.Fatalf("a database without backups schedules nothing: %+v", list)
	}
	r.backups.out = []string{"backup db/x: 12 objects"}
	run := r.run("db")
	if run.Status != store.JobSucceeded || run.Output != "backup db/x: 12 objects" || len(r.backups.ran) != 1 || r.backups.ran[0] != ref("db") || len(r.runner.requests()) != 0 {
		t.Errorf("got %+v, backed up %v", run, r.backups.ran)
	}
	r.backups.err = errors.New("dump: pg_dump exited with code 1: FATAL: password authentication failed")
	run = r.run("db")
	if run.Status != store.JobFailed || !strings.Contains(run.Detail, "password authentication failed") {
		t.Errorf("got %+v", run)
	}
	if r.ev.types() != "job.failed:db" {
		t.Errorf("a failed backup must raise job.failed, got %q", r.ev.types())
	}
}

func TestRestoresRecordedByTheDatabaseAreNotRunsOfTheJob(t *testing.T) {
	r := newRig(t, databaseInstance("db", &model.Backups{Schedule: "0 3 * * *"}))
	r.run("db")
	r.st.CreateJobRun(context.Background(), store.JobRun{ID: "restore", Ref: ref("db"), Trigger: TriggerRestore, Status: store.JobRunning, StartedAt: r.now.Add(time.Minute)})
	r.st.FinishJobRun(context.Background(), "restore", store.JobFailed, "pg_restore failed", "", r.now.Add(2*time.Minute))

	list, _ := r.s.Jobs(context.Background())
	if list[0].LastRun == nil || list[0].LastRun.Trigger != TriggerManual {
		t.Errorf("the last run is the backup, not the restore: %+v", list[0].LastRun)
	}
	runs, err := r.s.runsOf(context.Background(), ref("db"), 10)
	if err != nil || len(runs) != 1 {
		t.Fatalf("%+v %v", runs, err)
	}
	r.backups.err = nil
	r.run("db")
	r.s.report(r.s.entries[ref("db")], store.JobSucceeded, "", "")
	if r.ev.types() != "" {
		t.Errorf("a failed restore is not a failure streak of the backup: %s", r.ev.types())
	}
}

// --- scheduling ------------------------------------------------------------

func TestOnlyDueUnpausedJobsFireAndTheNextRunMovesOn(t *testing.T) {
	r := newRig(t)
	// A job without a schedule runs on demand only.
	r.s.Reload([]model.Instance{
		instance("due", model.Job{Schedule: "*/5 * * * *", Action: host("true")}),
		instance("later", model.Job{Schedule: "0 4 * * *", Action: host("true")}),
		instance("paused", model.Job{Schedule: "*/5 * * * *", Paused: true, Action: host("true")}),
		withoutSchedule(instance("manual", model.Job{Action: host("true")})),
	})
	r.s.state[ref("due")].next = r.now.Add(-time.Second)
	r.s.state[ref("later")].next = r.now.Add(4 * time.Hour)
	r.s.state[ref("paused")].next = r.now.Add(-time.Second)

	r.s.fireDue(r.now)
	r.s.Shutdown(5 * time.Second)

	count := func(job string) int { return len(r.runs(job)) }
	if count("due") != 1 || count("later") != 0 || count("paused") != 0 || count("manual") != 0 {
		t.Errorf("runs: due=%d later=%d paused=%d manual=%d", count("due"), count("later"), count("paused"), count("manual"))
	}
	if got := r.s.state[ref("due")].next; !got.Equal(time.Date(2026, 10, 18, 12, 5, 0, 0, time.UTC)) {
		t.Errorf("next run of a */5 job at 12:00:00 must be 12:05, got %s", got)
	}
	if !r.s.state[ref("manual")].next.IsZero() {
		t.Error("an on-demand job has no next run")
	}
	if got := r.runs("due")[0].Trigger; got != TriggerSchedule {
		t.Errorf("trigger %q", got)
	}

	r.s.fireDue(r.now) // nothing is due any more
	r.s.Shutdown(5 * time.Second)
	if count("due") != 1 {
		t.Error("a job must not fire twice for the same time")
	}
}

func withoutSchedule(i model.Instance) model.Instance {
	i.Service.Spec.(*model.Job).Schedule = ""
	return i
}

func TestAJobStillRunningIsSkippedNotStackedAndNotAlerted(t *testing.T) {
	r := newRig(t, instance("slow", model.Job{Action: host("x")}))
	r.runner.hold = make(chan struct{})

	_, done, err := r.s.Run(context.Background(), ref("slow"), TriggerManual)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.s.Run(context.Background(), ref("slow"), TriggerManual); !errors.Is(err, ErrBusy) {
		t.Errorf("want ErrBusy, got %v", err)
	}
	r.s.state[ref("slow")].next = r.now.Add(-time.Second)
	r.s.fireDue(r.now)

	close(r.runner.hold)
	<-done
	var skipped, ok int
	runs := r.runs("slow")
	for _, run := range runs {
		switch run.Status {
		case store.JobSkipped:
			skipped++
		case store.JobSucceeded:
			ok++
		}
	}
	if skipped != 1 || ok != 1 || len(runs) != 2 {
		t.Errorf("want one skipped and one succeeded run, got %+v", runs)
	}
	if r.ev.types() != "" {
		t.Errorf("a skip is not an incident: %s", r.ev.types())
	}
}

func TestManualRunWorksOnPausedJobsAndRejectsUnknownOnes(t *testing.T) {
	r := newRig(t, instance("p", model.Job{Paused: true, Action: host("true")}))
	if run := r.run("p"); run.Status != store.JobSucceeded || run.Trigger != TriggerManual {
		t.Errorf("got %+v", run)
	}
	if _, _, err := r.s.Run(context.Background(), ref("nope"), TriggerManual); !errors.Is(err, ErrUnknownJob) {
		t.Errorf("want ErrUnknownJob, got %v", err)
	}
	if _, err := r.s.Runs(context.Background(), ref("nope"), "", 5); !errors.Is(err, ErrUnknownJob) {
		t.Errorf("want ErrUnknownJob, got %v", err)
	}
	page, err := r.s.Runs(context.Background(), ref("p"), "", 5)
	if err != nil || len(page.Items) != 1 {
		t.Errorf("%+v %v", page, err)
	}
}

func TestAStoppedInstanceFiresNothingNotEvenOnDemand(t *testing.T) {
	off := false
	stopped := instance("off", model.Job{Action: host("true")})
	stopped.Service.Spec.(*model.Job).Enabled = &off
	r := newRig(t, stopped)
	if _, _, err := r.s.Run(context.Background(), ref("off"), TriggerManual); !errors.Is(err, ErrUnknownJob) {
		t.Errorf("a service the file stops is not a job: %v", err)
	}
}

func TestReloadKeepsTheNextTimeOfAJobWhoseScheduleDidNotChange(t *testing.T) {
	r := newRig(t, instance("a", model.Job{Schedule: "0 4 * * *", Action: host("true")}), instance("b", model.Job{Schedule: "0 4 * * *", Action: host("true")}))
	kept := r.s.state[ref("a")].next
	if !kept.Equal(time.Date(2026, 10, 19, 4, 0, 0, 0, time.UTC)) {
		t.Fatalf("next %s", kept)
	}
	r.now = r.now.Add(time.Hour)
	r.s.Reload([]model.Instance{
		instance("a", model.Job{Schedule: "0 4 * * *", Action: host("true", "more")}),
		instance("b", model.Job{Schedule: "0 5 * * *", Action: host("true")}),
	})
	if got := r.s.state[ref("a")].next; !got.Equal(kept) {
		t.Errorf("unchanged schedule keeps its time: %s", got)
	}
	if got := r.s.state[ref("b")].next; !got.Equal(time.Date(2026, 10, 19, 5, 0, 0, 0, time.UTC)) {
		t.Errorf("a rescheduled job gets a new time: %s", got)
	}
}

func TestAJobRemovedWhileItRunsIsRecordedThenForgotten(t *testing.T) {
	r := newRig(t, instance("slow", model.Job{Action: host("x")}))
	r.runner.hold = make(chan struct{})
	id, done, _ := r.s.Run(context.Background(), ref("slow"), TriggerManual)
	r.s.Reload(nil)
	if _, ok := r.s.state[ref("slow")]; !ok {
		t.Fatal("a running job stays known until it ends")
	}
	close(r.runner.hold)
	<-done
	run, _ := r.st.GetJobRun(context.Background(), id)
	if run.Status != store.JobSucceeded {
		t.Errorf("got %+v", run)
	}
	if _, ok := r.s.state[ref("slow")]; ok {
		t.Error("forgotten once finished")
	}
}

// --- history ---------------------------------------------------------------

func TestRecoverMarksInterruptedRunsAsFailed(t *testing.T) {
	r := newRig(t, instance("j", model.Job{Action: host("true")}))
	r.st.CreateJobRun(context.Background(), store.JobRun{ID: "dead", Ref: ref("j"), Trigger: TriggerSchedule, Status: store.JobRunning, StartedAt: r.now})
	if err := r.s.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	run, _ := r.st.GetJobRun(context.Background(), "dead")
	if run.Status != store.JobFailed || !strings.Contains(run.Detail, "interrupted") || run.FinishedAt == nil {
		t.Errorf("got %+v", run)
	}
}

func TestJobsReportsNextAndLastRunWithoutCommandArguments(t *testing.T) {
	r := newRig(t, instance("j", model.Job{Schedule: "@every 10m", Action: host("echo", "secret-arg")}))
	next := r.now.Add(7 * time.Minute)
	r.s.state[ref("j")].next = next
	r.run("j")
	jobs, err := r.s.Jobs(context.Background())
	if err != nil || len(jobs) != 1 {
		t.Fatal(err)
	}
	j := jobs[0]
	if j.Kind != KindHost || j.Target != "echo" || j.Timezone != "UTC" || j.LastRun == nil || j.LastRun.Status != store.JobSucceeded ||
		j.NextRun == nil || !j.NextRun.Equal(next) || j.Ref != ref("j") {
		t.Errorf("unexpected status: %+v", j)
	}
}

func TestAnHTTPJobIsListedWithoutItsQuery(t *testing.T) {
	r := newRig(t, instance("cron", model.Job{Action: httpAction("https://shop.example/api/cron?token=hunter2")}))
	jobs, _ := r.s.Jobs(context.Background())
	if jobs[0].Kind != KindHTTP || jobs[0].Target != "GET https://shop.example/api/cron" {
		t.Errorf("%+v", jobs[0])
	}
}

func TestOldRunsArePruned(t *testing.T) {
	r := newRig(t, instance("j", model.Job{Action: host("true")}))
	for i := range keepRuns + 5 {
		id := string(rune('a'+i%26)) + string(rune('a'+i/26)) + "x"
		r.st.CreateJobRun(context.Background(), store.JobRun{ID: id, Ref: ref("j"), Trigger: TriggerSchedule, Status: store.JobRunning, StartedAt: r.now.Add(-time.Duration(i+1) * time.Minute)})
		r.st.FinishJobRun(context.Background(), id, store.JobSucceeded, "", "", r.now)
	}
	r.run("j")
	page, _ := r.st.JobRuns(context.Background(), ref("j"), "", 500)
	if len(page.Items) != keepRuns {
		t.Errorf("want %d runs kept, got %d", keepRuns, len(page.Items))
	}
}

func TestShutdownWaitsForRunningJobs(t *testing.T) {
	r := newRig(t, instance("slow", model.Job{Action: host("x")}))
	r.runner.hold = make(chan struct{})
	_, done, _ := r.s.Run(context.Background(), ref("slow"), TriggerManual)
	if r.s.Shutdown(50 * time.Millisecond) {
		t.Error("Shutdown must report a run still in flight")
	}
	close(r.runner.hold)
	<-done
	if !r.s.Shutdown(time.Second) {
		t.Error("Shutdown must return true once idle")
	}
}
