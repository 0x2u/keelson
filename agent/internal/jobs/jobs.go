// Package jobs runs the scheduled jobs of the services of this server: the `job` services (an HTTP call, a command on the
// host, a command in a throwaway container, the backup of a database) and the backups a `database` service schedules.
// It replaces the cron workflows that call a service's endpoints from outside and the crontab of the server, and it keeps
// the history of every run in the store, under the reference of the service.
//
// The scheduler does not execute an action itself: it builds the request of a step and hands it to a steps.Runner, the
// one engine that runs steps for deployments too. What it owns is the time (when a job fires, what was missed), the
// concurrency (a job never overlaps itself), the record of each run and the alerts that follow from it.
package jobs

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/schedule"
	"github.com/0x2u/keelson/agent/internal/steps"
	"github.com/0x2u/keelson/agent/internal/store"
)

const (
	keepRuns         = 200
	maxOutputKept    = 4096
	maxTick          = time.Minute // re-read the clock at least this often: it can jump
	failureLookback  = 50
	shutdownGraceMax = 30 * time.Second
)

// Triggers of a run recorded by the scheduler. The databases record their restores and clones under the same reference
// with the triggers TriggerRestore and TriggerClone: those are not runs of the job and the scheduler leaves them out of
// its judgements.
const (
	TriggerSchedule = "schedule"
	TriggerManual   = "manual"
	TriggerCatchUp  = "catch-up"
	TriggerRestore  = "restore"
	TriggerClone    = "clone"
)

// Kinds of action a job reports in its Status.
const (
	KindRun    = "run"
	KindHost   = "host"
	KindHTTP   = "http"
	KindBackup = "backup"
)

// ErrUnknownJob is returned for a job that is not configured.
var ErrUnknownJob = errors.New("unknown job")

// ErrBusy is returned when a job is already running.
var ErrBusy = errors.New("the job is already running")

// ErrNotBuilt is returned for a job built from the source that no deployment has built yet.
var ErrNotBuilt = errors.New("the job is not built yet: deploy it first")

// Env resolves what a job's action sees. The scheduler never reads a secret itself.
type Env interface {
	// For returns the variables of the service ref as a step of it sees them: its plain variables, the variables its
	// `uses` hand over, and the secrets it declares, resolved for its environment.
	For(ctx context.Context, ref model.Ref) (map[string]string, error)
	// Secret returns the value of one secret of the project as the service ref would receive it, whether or not the
	// service lists it in `secrets:`: the token of an HTTP action's `bearer.secret`.
	Secret(ctx context.Context, ref model.Ref, name string) (string, error)
	// Networks are what a container of the job joins, the one it starts on ("" is the engine's shared bridge) and the
	// others, once they exist.
	Networks(ctx context.Context, ref model.Ref) (network string, extra []string, err error)
}

// Backups runs the backup of a database service: what a database's `backups.schedule` fires.
type Backups interface {
	Backup(ctx context.Context, ref model.Ref, out func(line string)) error
}

// entry is one thing the scheduler fires: a job service, or the backups of a database service.
type entry struct {
	ref     model.Ref
	kind    string
	action  model.Action
	retry   *model.Retry
	secrets []string
	// built marks a job that runs in the image its deployments build.
	built bool
	// schedulesBackups marks the backups section of a database service: the databases run it, not the step runner.
	schedulesBackups bool

	cron     string
	timezone string
	sched    schedule.Schedule
	hasSched bool
	paused   bool
	catchUp  bool

	timeout    time.Duration
	alertAfter int
	realert    time.Duration
}

// Scheduler fires jobs at their times.
type Scheduler struct {
	store   *store.Store
	runner  steps.Runner
	env     Env
	backups Backups
	emit    notify.Emitter
	log     *slog.Logger
	now     func() time.Time

	mu      sync.Mutex
	entries map[model.Ref]*entry
	state   map[model.Ref]*jobState
	wake    chan struct{}
	wg      sync.WaitGroup

	// alerts is the job.failed state of each failure streak when no ledger keeps it (tests, an emitter without one).
	alerts map[model.Ref]notify.JobAlert
}

type jobState struct {
	next    time.Time
	running bool
}

// retryUndelivered is how long after a job.failed that did not get through the next failed run may try again.
const retryUndelivered = 15 * time.Minute

// ledger is where the alert state of jobs is kept across restarts: the notification service's, when the emitter has one.
func (s *Scheduler) ledger() *notify.Ledger {
	if l, ok := s.emit.(interface{ Ledger() *notify.Ledger }); ok {
		return l.Ledger()
	}
	return nil
}

func (s *Scheduler) alertOf(ref model.Ref) (notify.JobAlert, bool) {
	if l := s.ledger(); l != nil {
		return l.JobAlert(ref)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	a, ok := s.alerts[ref]
	return a, ok
}

func (s *Scheduler) setAlert(ref model.Ref, a notify.JobAlert) {
	if l := s.ledger(); l != nil {
		l.SetJobAlert(ref, a)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.alerts == nil {
		s.alerts = map[model.Ref]notify.JobAlert{}
	}
	s.alerts[ref] = a
}

func (s *Scheduler) clearAlert(ref model.Ref) {
	if l := s.ledger(); l != nil {
		l.ClearJobAlert(ref)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.alerts, ref)
}

// New returns a Scheduler with nothing to fire until Reload gives it the instances of the server. emit may be nil.
func New(st *store.Store, runner steps.Runner, env Env, backups Backups, emit notify.Emitter, log *slog.Logger) *Scheduler {
	if log == nil {
		log = slog.Default()
	}
	return &Scheduler{
		store: st, runner: runner, env: env, backups: backups, emit: emit, log: log, now: time.Now,
		entries: map[model.Ref]*entry{},
		state:   map[model.Ref]*jobState{},
		wake:    make(chan struct{}, 1),
	}
}

// entriesOf lists what the instances ask the scheduler to fire: the `job` services, and the `database` services that
// have a `backups` section. A stopped instance (its project, environment or service disabled) fires nothing, not even on
// demand.
func (s *Scheduler) entriesOf(instances []model.Instance) map[model.Ref]*entry {
	out := map[model.Ref]*entry{}
	for _, inst := range instances {
		if !inst.Enabled() {
			continue
		}
		var e *entry
		switch spec := inst.Service.Spec.(type) {
		case *model.Job:
			e = &entry{
				ref: inst.Ref, kind: kindOf(spec.Action), action: spec.Does(), retry: spec.Retry, secrets: spec.Secrets, built: spec.Build != nil,
				cron: spec.Cron(), timezone: spec.Timezone, paused: spec.Paused, catchUp: spec.CatchUp,
				timeout: spec.RunTimeout(), alertAfter: spec.AlertThreshold(), realert: spec.Realert(),
			}
			e.sched, e.hasSched = s.parse(e, spec.Location())
		case *model.Database:
			b := spec.Backups
			if b == nil {
				continue
			}
			e = &entry{
				ref: inst.Ref, kind: KindBackup, action: model.Action{Backup: inst.Ref.Service}, schedulesBackups: true,
				cron: b.Cron(), timezone: b.Timezone, paused: b.Paused, catchUp: b.CatchUp,
				timeout: b.RunTimeout(), alertAfter: b.AlertThreshold(), realert: b.Realert(),
			}
			e.sched, e.hasSched = s.parse(e, b.Location())
		default:
			continue
		}
		out[inst.Ref] = e
	}
	return out
}

// parse reads the schedule of an entry. A job without one runs on demand only; one that does not parse (the loader
// refuses it, so this is a file that skipped validation) never fires.
func (s *Scheduler) parse(e *entry, loc *time.Location) (schedule.Schedule, bool) {
	if e.cron == "" {
		return schedule.Schedule{}, false
	}
	sc, err := schedule.Parse(e.cron, loc)
	if err != nil {
		s.log.Error("job schedule does not parse: it will not fire", "job", e.ref.String(), "err", err)
		return schedule.Schedule{}, false
	}
	return sc, true
}

func kindOf(a model.Action) string {
	switch {
	case a.Backup != "":
		return KindBackup
	case a.HTTP != nil:
		return KindHTTP
	case len(a.Host) > 0:
		return KindHost
	}
	return KindRun
}

// Reload replaces the jobs with those of the instances. A job whose schedule did not change keeps its next time; a new,
// resumed or rescheduled one gets a fresh one; a paused or on-demand one has none. A job that is running keeps its
// running flag, and one that was removed while it ran stays known until it has finished, so that its run is recorded.
func (s *Scheduler) Reload(instances []model.Instance) {
	now := s.now()
	next := s.entriesOf(instances)
	s.mu.Lock()
	state := map[model.Ref]*jobState{}
	for ref, e := range next {
		st := s.state[ref]
		if st == nil {
			st = &jobState{}
		}
		old, existed := s.entries[ref]
		switch {
		case e.paused || !e.hasSched:
			st.next = time.Time{}
		case !existed || old.paused || old.cron != e.cron || old.timezone != e.timezone || st.next.IsZero():
			st.next = e.sched.Next(now)
		}
		state[ref] = st
	}
	for ref, st := range s.state {
		if _, ok := state[ref]; !ok && st.running {
			state[ref] = st
		}
	}
	s.entries, s.state = next, state
	s.mu.Unlock()
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// Recover marks runs that were still running when the agent stopped as failed. Call it once before Serve.
func (s *Scheduler) Recover(ctx context.Context) error {
	runs, err := s.store.RunningJobRuns(ctx)
	if err != nil {
		return err
	}
	for _, r := range runs {
		if err := s.store.FinishJobRun(ctx, r.ID, store.JobFailed, "interrupted: the agent restarted", "", s.now()); err != nil {
			return err
		}
	}
	return nil
}

// Serve fires jobs until ctx ends. Runs already started are not interrupted: call Shutdown to wait for them.
func (s *Scheduler) Serve(ctx context.Context) {
	now := s.now()
	s.noteMissed(now)
	s.mu.Lock()
	for ref, e := range s.entries {
		if !e.paused && e.hasSched {
			s.state[ref].next = e.sched.Next(now)
		}
	}
	s.mu.Unlock()

	for {
		wait := maxTick
		if next, ok := s.earliest(); ok {
			if d := next.Sub(s.now()); d < wait {
				wait = max(d, 0)
			}
		}
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-s.wake:
			// The configuration changed: work out the wait again.
			t.Stop()
			continue
		case <-t.C:
		}
		s.fireDue(s.now())
	}
}

func (s *Scheduler) earliest() (time.Time, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var best time.Time
	for ref, e := range s.entries {
		st := s.state[ref]
		if st == nil || e.paused || st.next.IsZero() {
			continue
		}
		if best.IsZero() || st.next.Before(best) {
			best = st.next
		}
	}
	return best, !best.IsZero()
}

// fireDue starts every job whose time has come and schedules its next run.
func (s *Scheduler) fireDue(now time.Time) {
	for _, e := range s.entryList() {
		s.mu.Lock()
		st := s.state[e.ref]
		due := st != nil && !e.paused && e.hasSched && !st.next.IsZero() && !st.next.After(now)
		if due {
			st.next = e.sched.Next(now)
		}
		s.mu.Unlock()
		if !due {
			continue
		}
		switch _, _, err := s.start(context.Background(), e, TriggerSchedule); {
		case errors.Is(err, ErrBusy):
			s.skip(e)
		case errors.Is(err, ErrNotBuilt):
			s.log.Info("a scheduled job waits for its first deployment", "job", e.ref.String())
		case err != nil:
			s.log.Error("could not start a scheduled job", "job", e.ref.String(), "err", err)
		}
	}
}

// skip records that a firing was dropped because the previous run is still going.
func (s *Scheduler) skip(e *entry) {
	ctx := context.Background()
	id := store.NewID()
	at := s.now()
	if err := s.store.CreateJobRun(ctx, store.JobRun{ID: id, Ref: e.ref, Trigger: TriggerSchedule, Status: store.JobRunning, StartedAt: at}); err != nil {
		s.log.Error("record skipped job run", "job", e.ref.String(), "err", err)
		return
	}
	_ = s.store.FinishJobRun(ctx, id, store.JobSkipped, "the previous run is still going", "", at)
	s.log.Warn("scheduled job skipped: the previous run is still going", "job", e.ref.String())
}

// Run runs a job now with the given trigger ("manual" for a request), whatever its schedule and even if paused. It
// returns the run ID at once; done closes when the run has ended. ctx bounds only the recording of the start: the run
// goes on after the request that asked for it is gone, within the job's own timeout.
func (s *Scheduler) Run(ctx context.Context, ref model.Ref, trigger string) (string, <-chan struct{}, error) {
	e, ok := s.entry(ref)
	if !ok {
		return "", nil, ErrUnknownJob
	}
	return s.start(ctx, e, trigger)
}

// imageOf is the image a built job runs in: the version its last deployment put in force. "" for another job.
func (s *Scheduler) imageOf(ctx context.Context, e *entry) (string, error) {
	if !e.built {
		return "", nil
	}
	st, err := s.store.GetServiceState(ctx, e.ref)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return "", err
	}
	// Before it was built from the source, the job may have been deployed as a mere record: that is no image.
	if !strings.HasPrefix(st.Version, e.ref.JobImages()+":") {
		return "", ErrNotBuilt
	}
	return st.Version, nil
}

func (s *Scheduler) start(ctx context.Context, e *entry, trigger string) (string, <-chan struct{}, error) {
	image, err := s.imageOf(ctx, e)
	if err != nil {
		return "", nil, err
	}
	s.mu.Lock()
	st := s.state[e.ref]
	if st == nil {
		s.mu.Unlock()
		return "", nil, ErrUnknownJob
	}
	if st.running {
		s.mu.Unlock()
		return "", nil, ErrBusy
	}
	st.running = true
	s.mu.Unlock()

	id := store.NewID()
	startedAt := s.now()
	if err := s.store.CreateJobRun(ctx, store.JobRun{ID: id, Ref: e.ref, Trigger: trigger, Status: store.JobRunning, StartedAt: startedAt}); err != nil {
		s.release(e.ref)
		return "", nil, err
	}

	done := make(chan struct{})
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer close(done)
		defer s.release(e.ref)
		s.execute(e, id, image)
	}()
	return id, done, nil
}

func (s *Scheduler) release(ref model.Ref) {
	s.mu.Lock()
	if st := s.state[ref]; st != nil {
		st.running = false
		// A job removed from the configuration while it ran is forgotten once it has finished.
		if _, ok := s.entries[ref]; !ok {
			delete(s.state, ref)
		}
	}
	s.mu.Unlock()
}

// Shutdown waits for running jobs to finish, up to the timeout.
func (s *Scheduler) Shutdown(timeout time.Duration) bool {
	done := make(chan struct{})
	go func() { s.wg.Wait(); close(done) }()
	select {
	case <-done:
		return true
	case <-time.After(min(timeout, shutdownGraceMax)):
		return false
	}
}

// tail keeps the last maxOutputKept bytes of the lines it is given.
type tail struct {
	mu    sync.Mutex
	lines []string
	size  int
	part  []byte
}

func (t *tail) write(line string) {
	t.lines = append(t.lines, line)
	t.size += len(line) + 1
	for t.size > maxOutputKept && len(t.lines) > 1 {
		t.size -= len(t.lines[0]) + 1
		t.lines = t.lines[1:]
	}
}

// Write implements io.Writer: the runner writes what the action printed, and tail keeps its last lines.
func (t *tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.part = append(t.part, p...)
	for {
		i := strings.IndexByte(string(t.part), '\n')
		if i < 0 {
			break
		}
		t.write(strings.TrimSuffix(string(t.part[:i]), "\r"))
		t.part = t.part[i+1:]
	}
	return len(p), nil
}

// String is the kept output; a last line without a newline counts.
func (t *tail) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	lines := t.lines
	if len(t.part) > 0 {
		lines = append(append([]string(nil), lines...), string(t.part))
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}

// execute runs one job and records and reports the outcome.
func (s *Scheduler) execute(e *entry, runID, image string) {
	ctx, cancel := context.WithTimeout(context.Background(), e.timeout)
	defer cancel()

	var out tail
	err := s.perform(ctx, e, runID, image, &out)

	status, detail := store.JobSucceeded, ""
	if err != nil {
		status, detail = store.JobFailed, redact(err.Error(), e.action.HTTP)
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			detail = fmt.Sprintf("timed out after %s", e.timeout)
		}
	}
	output := out.String()
	bg := context.Background()
	if ferr := s.store.FinishJobRun(bg, runID, status, detail, output, s.now()); ferr != nil {
		s.log.Error("record job run", "job", e.ref.String(), "run", runID, "err", ferr)
	}
	if perr := s.store.PruneJobRuns(bg, e.ref, keepRuns); perr != nil {
		s.log.Warn("prune job runs", "job", e.ref.String(), "err", perr)
	}
	s.log.Info("job run finished", "job", e.ref.String(), "run", runID, "status", status, "detail", detail)
	s.report(e, status, detail, output)
}

// perform runs the action of the entry: through the step runner for a job, through the databases for the backups a
// database schedules. image is the one a built job runs in.
func (s *Scheduler) perform(ctx context.Context, e *entry, runID, image string, out *tail) error {
	if e.schedulesBackups {
		return s.backups.Backup(ctx, e.ref, func(line string) { _, _ = out.Write([]byte(line + "\n")) })
	}
	env, err := s.env.For(ctx, e.ref)
	if err != nil {
		return fmt.Errorf("resolve the environment: %w", err)
	}
	env = withJobName(env, e.ref)
	if h := e.action.HTTP; h != nil && h.Bearer != nil {
		name, value, err := s.bearer(ctx, e.ref, h.Bearer)
		if err != nil {
			return err
		}
		env[name] = value
	}
	req := steps.Request{
		Ref:        e.ref,
		Deployment: runID,
		Step:       model.Step{Name: e.ref.Service, Action: e.action, Timeout: model.D(e.timeout), Secrets: e.secrets, Retry: e.retry},
		Env:        env,
		Image:      image,
		Version:    image,
	}
	if e.action.Run != nil {
		if req.Network, req.ExtraNetworks, err = s.env.Networks(ctx, e.ref); err != nil {
			return err
		}
	}
	return s.runner.Run(ctx, req, out)
}

// withJobName copies env (the resolver's map is not ours to change) and adds the variable that tells a command which job
// runs it.
func withJobName(env map[string]string, ref model.Ref) map[string]string {
	out := make(map[string]string, len(env)+1)
	for k, v := range env {
		out[k] = v
	}
	out["KEELSON_JOB"] = ref.String()
	return out
}

// bearer resolves the token of an HTTP action and the name it travels under in the request's environment: the name of
// the project secret, or of the variable of the service it is read from.
func (s *Scheduler) bearer(ctx context.Context, ref model.Ref, b *model.Bearer) (name, value string, err error) {
	if b.Secret != "" {
		value, err = s.env.Secret(ctx, ref, b.Secret)
		if err != nil {
			return "", "", fmt.Errorf("bearer secret %s: %w", b.Secret, err)
		}
		if value == "" {
			return "", "", fmt.Errorf("bearer secret %s has no value", b.Secret)
		}
		return b.Secret, value, nil
	}
	from := model.Of(ref.Project, b.From, ref.Env)
	vars, err := s.env.For(ctx, from)
	if err != nil {
		return "", "", fmt.Errorf("bearer from %s: %w", b.From, err)
	}
	value = vars[b.Env]
	if value == "" {
		return "", "", fmt.Errorf("%s of %s is not set", b.Env, b.From)
	}
	return b.Env, value, nil
}

// redact removes from an error message the address of an HTTP action: a URL may carry a token in its query, and some
// HTTP clients put the whole URL in their errors.
func redact(msg string, h *model.HTTPAction) string {
	if h == nil || h.URL == "" {
		return msg
	}
	msg = strings.ReplaceAll(msg, h.URL, redactedURL(h.URL))
	if u, err := url.Parse(h.URL); err == nil && u.RawQuery != "" {
		msg = strings.ReplaceAll(msg, u.RawQuery, "[redacted]")
	}
	return msg
}

func redactedURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "[redacted]"
	}
	return u.Scheme + "://" + u.Host + u.Path
}

// report raises job.failed once a failure streak reaches alert_after, and job.recovered when a job that had alerted
// succeeds again.
func (s *Scheduler) report(e *entry, status, detail, output string) {
	if s.emit == nil {
		return
	}
	runs, err := s.runsOf(context.Background(), e.ref, failureLookback)
	if err != nil {
		s.log.Error("read job history", "job", e.ref.String(), "err", err)
		return
	}
	// runs[0] is the run that just ended.
	if status == store.JobFailed {
		if streak := failureStreak(runs); streak >= e.alertAfter {
			s.alertFailure(e, streak, detail, output)
		}
		return
	}
	// A streak that alerted ends here (the ledger knows it; an agent upgraded in the middle of one is told by the history).
	_, alerted := s.alertOf(e.ref)
	s.clearAlert(e.ref)
	if alerted || (len(runs) > 1 && failureStreak(runs[1:]) >= e.alertAfter) {
		s.emit.Emit(notify.Event{
			Type: "job.recovered", Severity: notify.SeverityInfo, Ref: e.ref,
			Title: fmt.Sprintf("job %s is working again", e.ref),
		})
	}
}

// alertFailure raises job.failed for a failure streak that reached alert_after. It is raised when none was for this
// streak, again when the last one did not get through (Telegram unreachable at that moment: silence would follow until a
// success), and again each realert_after while the streak goes on. What was sent, and whether it arrived, is remembered.
func (s *Scheduler) alertFailure(e *entry, streak int, detail, output string) {
	now := s.now()
	last, had := s.alertOf(e.ref)
	switch {
	case !had:
	case !last.Delivered && now.Sub(last.At) >= retryUndelivered:
	case last.Delivered && e.realert > 0 && now.Sub(last.At) >= e.realert:
	default:
		return
	}
	msg := detail
	if streak > 1 {
		msg += fmt.Sprintf(" (%d failed runs in a row)", streak)
	}
	// What an HTTP endpoint answered stays in the run's output, not in the message: an error page is not for a chat. A
	// command's last line is, as it usually says what went wrong.
	if e.kind != KindHTTP {
		if line := lastLine(output); line != "" {
			msg += "\n" + line
		}
	}
	// Pending until the notifier says: a second failed run in the next seconds must not send it twice.
	s.setAlert(e.ref, notify.JobAlert{At: now, Delivered: false})
	s.emit.Emit(notify.Event{
		Type: "job.failed", Severity: notify.SeverityWarning, Ref: e.ref,
		Title: fmt.Sprintf("job %s failed", e.ref), Message: msg,
		Done: func(delivered bool) { s.setAlert(e.ref, notify.JobAlert{At: now, Delivered: delivered}) },
	})
}

// runsOf returns the newest runs of a job, leaving out the restores and clones a database recorded under the same
// reference.
func (s *Scheduler) runsOf(ctx context.Context, ref model.Ref, limit int) ([]store.JobRun, error) {
	page, err := s.store.JobRuns(ctx, ref, "", keepRuns)
	if err != nil {
		return nil, err
	}
	out := make([]store.JobRun, 0, limit)
	for _, r := range page.Items {
		if r.Trigger == TriggerRestore || r.Trigger == TriggerClone {
			continue
		}
		if out = append(out, r); len(out) == limit {
			break
		}
	}
	return out, nil
}

// noteMissed finds the scheduled runs that did not happen because the agent was not running (a restart, a reboot of the
// server) and says so: one run recorded as missed per job, and one job.missed for the whole outage. With catch_up the
// job then runs once, late. Only a job that has run on schedule before can have missed anything; occurrences older than
// a week are not counted.
func (s *Scheduler) noteMissed(now time.Time) {
	ctx := context.Background()
	for _, e := range s.entryList() {
		if e.paused || !e.hasSched {
			continue
		}
		runs, err := s.runsOf(ctx, e.ref, keepRuns)
		if err != nil {
			continue
		}
		var last time.Time
		for _, r := range runs { // newest first
			if r.Trigger == TriggerSchedule || r.Trigger == TriggerCatchUp {
				last = r.StartedAt
				break
			}
		}
		if last.IsZero() {
			continue
		}
		var first, latest time.Time
		count := 0
		for t := e.sched.Next(last); !t.IsZero() && t.Before(now.Add(-time.Minute)) && count < 10000; t = e.sched.Next(t) {
			if now.Sub(t) > 7*24*time.Hour {
				continue
			}
			if count == 0 {
				first = t
			}
			latest = t
			count++
		}
		if count == 0 {
			continue
		}
		detail := fmt.Sprintf("%d scheduled run(s) did not happen between %s and %s: the agent was not running", count, first.UTC().Format("2006-01-02 15:04"), latest.UTC().Format("2006-01-02 15:04"))
		id := store.NewID()
		if err := s.store.CreateJobRun(ctx, store.JobRun{ID: id, Ref: e.ref, Trigger: TriggerSchedule, Status: store.JobRunning, StartedAt: latest}); err == nil {
			_ = s.store.FinishJobRun(ctx, id, store.JobMissed, detail, "", latest)
		}
		s.log.Warn("scheduled runs were missed", "job", e.ref.String(), "count", count, "first", first, "last", latest)
		if s.emit != nil {
			s.emit.Emit(notify.Event{
				Type: "job.missed", Severity: notify.SeverityWarning, Ref: e.ref,
				Title: fmt.Sprintf("job %s missed %d run(s)", e.ref, count), Message: detail + ".",
			})
		}
		if e.catchUp {
			if _, _, err := s.start(ctx, e, TriggerCatchUp); err != nil {
				s.log.Error("could not run a missed job late", "job", e.ref.String(), "err", err)
			}
		}
	}
}

// failureStreak counts the failures at the head of runs (newest first), ignoring skipped runs and runs still going.
func failureStreak(runs []store.JobRun) int {
	n := 0
	for _, r := range runs {
		switch r.Status {
		case store.JobSkipped, store.JobRunning, store.JobMissed:
			continue
		case store.JobFailed:
			n++
		default:
			return n
		}
	}
	return n
}

func lastLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.LastIndex(s, "\n"); i >= 0 {
		s = s[i+1:]
	}
	if len(s) > 300 {
		s = s[:300] + "…"
	}
	return s
}

// Status describes a configured job for the API.
type Status struct {
	model.Ref
	Schedule string        `json:"schedule"`
	Timezone string        `json:"timezone"`
	Kind     string        `json:"kind"`
	Target   string        `json:"target"`
	Paused   bool          `json:"paused"`
	Running  bool          `json:"running"`
	NextRun  *time.Time    `json:"next_run,omitempty"`
	LastRun  *store.JobRun `json:"last_run,omitempty"`
}

// target describes what a job does without secrets: a URL may carry a token in its query, and command arguments may
// carry anything.
func target(e *entry) string {
	a := e.action
	switch e.kind {
	case KindHTTP:
		method := a.HTTP.Method
		if method == "" {
			method = "GET"
		}
		u, err := url.Parse(a.HTTP.URL)
		if err != nil {
			return method
		}
		return fmt.Sprintf("%s %s://%s%s", method, u.Scheme, u.Host, u.Path)
	case KindHost:
		return a.Host[0]
	case KindBackup:
		return "backup of database " + a.Backup
	}
	if e.built {
		return "container of the image it builds"
	}
	if a.Run != nil && a.Run.Image.Name != "" {
		return "container of image " + a.Run.Image.Name
	}
	return "container"
}

// Jobs lists every job with its next and last run, ordered by reference.
func (s *Scheduler) Jobs(ctx context.Context) ([]Status, error) {
	list := s.entryList()
	out := make([]Status, 0, len(list))
	for _, e := range list {
		tz := e.timezone
		if tz == "" {
			tz = "UTC"
		}
		st := Status{Ref: e.ref, Schedule: e.cron, Timezone: tz, Kind: e.kind, Target: target(e), Paused: e.paused}
		s.mu.Lock()
		if js := s.state[e.ref]; js != nil {
			st.Running = js.running
			if !e.paused && !js.next.IsZero() {
				next := js.next.UTC()
				st.NextRun = &next
			}
		}
		s.mu.Unlock()

		runs, err := s.runsOf(ctx, e.ref, 1)
		if err != nil {
			return nil, err
		}
		if len(runs) > 0 {
			st.LastRun = &runs[0]
		}
		out = append(out, st)
	}
	return out, nil
}

// Runs returns one page of a job's runs, newest first (the page size and the cursor are the store's). The restores a
// database recorded under its reference are included: they are told apart by their trigger.
func (s *Scheduler) Runs(ctx context.Context, ref model.Ref, cursor string, limit int) (store.Page[store.JobRun], error) {
	if _, ok := s.entry(ref); !ok {
		return store.Page[store.JobRun]{}, ErrUnknownJob
	}
	return s.store.JobRuns(ctx, ref, cursor, limit)
}

// entryList is the jobs in force, ordered by reference. The entries are never modified, only replaced by a reload.
func (s *Scheduler) entryList() []*entry {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*entry, 0, len(s.entries))
	for _, e := range s.entries {
		out = append(out, e)
	}
	sortEntries(out)
	return out
}

func (s *Scheduler) entry(ref model.Ref) (*entry, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.entries[ref]
	return e, ok
}

func sortEntries(list []*entry) {
	slices.SortFunc(list, func(a, b *entry) int {
		return cmp.Or(strings.Compare(a.ref.Project, b.ref.Project), strings.Compare(a.ref.Env, b.ref.Env), strings.Compare(a.ref.Service, b.ref.Service))
	})
}
