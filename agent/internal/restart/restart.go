// Package restart restarts the machine the agent runs on, at a time somebody chose: it waits for the work under way, backs
// the databases up, asks the host to restart, and checks afterwards that the services that ran before run again.
//
// The agent runs as an unprivileged account and cannot restart anything. Like an update of its own binary (see package
// selfupdate), it leaves a request in a directory of its own, and a root-owned systemd path unit starts `keelson-agent
// restart-host`, which does that one thing. The plan is kept in the same directory, so it survives a restart of the agent
// and of the machine, and needs no dashboard.
package restart

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/selfupdate"
)

// The files of the restart directory (<data-dir>/restart), and the units of the host's side.
const (
	Dir = "restart"
	// RequestName asks the host to restart. Its appearance starts ServiceUnit, which deletes it first.
	RequestName = "request.json"
	// StateName is the agent's own record: the plan, where it stands, how the last one went.
	StateName = "state.json"

	PathUnit    = "keelson-agent-restart.path"
	ServiceUnit = "keelson-agent-restart.service"
)

// Limits.
const (
	// MaxAhead is how far ahead a restart can be planned.
	MaxAhead = 31 * 24 * time.Hour
	// Late is how long after its time a restart still happens. Past it (the agent was off) it is given up: a machine must
	// not restart in the middle of the day because its night was missed.
	Late = 10 * time.Minute
	// PrepareWithin bounds the wait for the work under way and the backups together, for the same reason.
	PrepareWithin = time.Hour
	// RequestWithin is how old a request the host still obeys may be.
	RequestWithin = 5 * time.Minute
	// ObeyWithin is how long the machine may take to go down once asked: the agent alone may drain for 3 minutes.
	ObeyWithin = 10 * time.Minute
	// ReturnWithin is how long the services have to come back.
	ReturnWithin = 10 * time.Minute

	maxFileBytes = 256 << 10
)

// Request is request.json: what the agent asks the host.
type Request struct {
	RequestedAt time.Time `json:"requested_at"`
}

// CheckFresh refuses a request that is not from now: one left behind by a crash or brought back with a copy of the data
// directory must not restart a machine.
func (r Request) CheckFresh(now time.Time) error {
	if age := now.Sub(r.RequestedAt); age > RequestWithin || age < -time.Minute {
		return fmt.Errorf("the request is from %s, not from now", r.RequestedAt.UTC().Format(time.RFC3339))
	}
	return nil
}

// Refused is a request the state of the server does not allow.
type Refused struct{ Msg string }

func (e *Refused) Error() string { return e.Msg }

// Invalid is a request that makes no sense.
type Invalid struct{ Msg string }

func (e *Invalid) Error() string { return e.Msg }

// Options are what a Planner needs of the agent.
type Options struct {
	// Dir is the restart directory. Unit is the path unit of the host's side: nothing can be planned without that file.
	Dir, Unit string
	// BootID changes at each start of the machine (BootID reads the kernel's).
	BootID func() (string, error)
	// Working names the work a restart would cut short.
	Working func(ctx context.Context) ([]string, error)
	// Backup backs the databases up that have backups, and says how many.
	Backup func(ctx context.Context) (int, error)
	// Running lists the services that run.
	Running func(ctx context.Context) ([]string, error)
	// Emit tells the operator; Audit records what the agent did by itself.
	Emit  func(notify.Event)
	Audit func(action, detail string)
	Log   *slog.Logger

	// Now, Poll: the clock and the pace of the waits, for the tests.
	Now  func() time.Time
	Poll time.Duration
}

// record is state.json.
type record struct {
	apitypes.ServerRestart
	// BootID is the start of the machine the host was asked to end, and Before the services that ran then.
	BootID string   `json:"boot_id,omitempty"`
	Before []string `json:"before,omitempty"`
	// BackAt is when the agent found the machine restarted.
	BackAt *time.Time `json:"back_at,omitempty"`
}

// Planner plans and follows the restarts of this machine. One restart exists at a time.
type Planner struct {
	o Options

	mu  sync.Mutex
	rec record
	// cancel ends the preparation under way; nil when none is.
	cancel context.CancelFunc
	// wake tells Run that the plan changed.
	wake chan struct{}
}

// New reads what was planned before.
func New(o Options) *Planner {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Poll == 0 {
		o.Poll = 5 * time.Second
	}
	if o.BootID == nil {
		o.BootID = BootID
	}
	p := &Planner{o: o, wake: make(chan struct{}, 1)}
	p.rec.State = apitypes.ServerRestartIdle
	b, err := os.ReadFile(filepath.Join(o.Dir, StateName))
	switch {
	case errors.Is(err, os.ErrNotExist):
	case err != nil:
		o.Log.Warn("could not read the planned restart", "err", err)
	default:
		var rec record
		if len(b) > maxFileBytes || json.Unmarshal(b, &rec) != nil || rec.State == "" {
			o.Log.Warn("the planned restart could not be read: it is forgotten", "file", StateName)
			break
		}
		p.rec = rec
	}
	return p
}

// BootID is the identifier the kernel gives each start of the machine.
func BootID() (string, error) {
	b, err := os.ReadFile("/proc/sys/kernel/random/boot_id")
	return strings.TrimSpace(string(b)), err
}

// available says the host's side is installed and the agent can leave it a request.
func (p *Planner) available() bool {
	if p.o.Unit == "" {
		return false
	}
	if _, err := os.Stat(p.o.Unit); err != nil {
		return false
	}
	return syscall.Access(p.o.Dir, 0x2) == nil // W_OK
}

// View is what the API answers.
func (p *Planner) View() apitypes.ServerRestart {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.view()
}

func (p *Planner) view() apitypes.ServerRestart {
	v := p.rec.ServerRestart
	v.Available = p.available()
	v.Missing = slices.Clone(v.Missing)
	return v
}

// underWay says a restart began and is not over.
func underWay(s apitypes.ServerRestartState) bool {
	return s == apitypes.ServerRestartPreparing || s == apitypes.ServerRestartRestarting || s == apitypes.ServerRestartChecking
}

// Plan plans a restart, in place of the one that was planned.
func (p *Planner) Plan(req apitypes.ServerRestartRequest, by string) (apitypes.ServerRestart, error) {
	now := p.o.Now().UTC().Truncate(time.Second)
	at := now
	if req.At != nil {
		at = req.At.UTC().Truncate(time.Second)
	}
	switch {
	case at.Before(now.Add(-time.Minute)):
		return apitypes.ServerRestart{}, &Invalid{"at is in the past"}
	case at.After(now.Add(MaxAhead)):
		return apitypes.ServerRestart{}, &Invalid{"at is more than 31 days ahead"}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.available() {
		return apitypes.ServerRestart{}, &Refused{"this server's agent cannot restart the machine: the host's side is not installed. Run `sudo keelson-agent install --upgrade` once on the server"}
	}
	if underWay(p.rec.State) {
		return apitypes.ServerRestart{}, &Refused{"a restart is under way"}
	}
	next := record{ServerRestart: apitypes.ServerRestart{State: apitypes.ServerRestartScheduled, At: &at, SkipBackups: req.SkipBackups, RequestedBy: by}}
	if err := p.write(next); err != nil {
		return apitypes.ServerRestart{}, err
	}
	p.changed()
	return p.view(), nil
}

// Cancel calls off the restart that is planned or being prepared.
func (p *Planner) Cancel() (apitypes.ServerRestart, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch p.rec.State {
	case apitypes.ServerRestartScheduled, apitypes.ServerRestartPreparing:
	case apitypes.ServerRestartRestarting, apitypes.ServerRestartChecking:
		return apitypes.ServerRestart{}, &Refused{"the machine is already restarting"}
	default:
		return apitypes.ServerRestart{}, &Refused{"no restart is planned"}
	}
	next := p.rec
	next.State, next.Message, next.FinishedAt = apitypes.ServerRestartCancelled, "", p.now()
	if err := p.write(next); err != nil {
		return apitypes.ServerRestart{}, err
	}
	if p.cancel != nil {
		p.cancel()
	}
	p.changed()
	return p.view(), nil
}

func (p *Planner) now() *time.Time {
	t := p.o.Now().UTC().Truncate(time.Second)
	return &t
}

// write puts the record on disk, then in memory. The caller holds mu.
func (p *Planner) write(next record) error {
	next.Available = false // worked out at each read
	if err := selfupdate.WriteJSON(p.o.Dir, StateName, 0o600, next); err != nil {
		return err
	}
	p.rec = next
	return nil
}

func (p *Planner) changed() {
	select {
	case p.wake <- struct{}{}:
	default:
	}
}

// advance changes the record if it is still in the state from. A cancellation may have come first.
func (p *Planner) advance(from apitypes.ServerRestartState, change func(*record)) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.rec.State != from {
		return false
	}
	next := p.rec
	change(&next)
	if err := p.write(next); err != nil {
		p.o.Log.Error("could not record the restart of the server", "err", err)
		return false
	}
	return true
}

func (p *Planner) state() record {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.rec
}

// Run follows the plan until ctx ends.
func (p *Planner) Run(ctx context.Context) {
	// The agent stopped while it prepared: nothing was asked of the host, and what it had checked is out of date.
	if p.state().State == apitypes.ServerRestartPreparing {
		p.fail(apitypes.ServerRestartPreparing, "The agent stopped while it prepared the restart. The server was not restarted.", nil)
	}
	for ctx.Err() == nil {
		rec := p.state()
		switch rec.State {
		case apitypes.ServerRestartScheduled:
			if wait := rec.At.Sub(p.o.Now()); wait > 0 {
				// Woken now and then, because a timer does not see the clock of the machine being set.
				p.sleep(ctx, min(wait, time.Minute))
				continue
			}
			if p.o.Now().Sub(*rec.At) > Late {
				p.fail(rec.State, "The agent was not running at the time planned. The server was not restarted.", nil)
				continue
			}
			p.prepare(ctx)
		case apitypes.ServerRestartRestarting:
			p.follow(ctx, rec)
		case apitypes.ServerRestartChecking:
			p.check(ctx, rec)
		default:
			p.sleep(ctx, time.Hour)
		}
	}
}

// sleep waits, or until the plan changes.
func (p *Planner) sleep(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-p.wake:
	case <-t.C:
	}
}

// prepare waits for the work under way, backs the databases up and asks the host to restart.
func (p *Planner) prepare(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, PrepareWithin)
	defer cancel()
	p.mu.Lock()
	if p.rec.State != apitypes.ServerRestartScheduled {
		p.mu.Unlock()
		return
	}
	next := p.rec
	next.State, next.StartedAt, next.Message = apitypes.ServerRestartPreparing, p.now(), "Waiting for the work under way."
	if err := p.write(next); err != nil {
		p.mu.Unlock()
		p.o.Log.Error("could not record the restart of the server", "err", err)
		p.sleep(parent, time.Minute)
		return
	}
	p.cancel = cancel
	p.mu.Unlock()
	defer func() {
		p.mu.Lock()
		p.cancel = nil
		p.mu.Unlock()
	}()

	why := p.obstacle(ctx)
	switch {
	case parent.Err() != nil:
		return // the agent stops: the next start settles it
	case why != "":
		p.fail(apitypes.ServerRestartPreparing, why+" The server was not restarted.", nil)
		return
	}
	before, err := p.o.Running(ctx)
	if err != nil {
		p.fail(apitypes.ServerRestartPreparing, "The state of the services could not be read ("+err.Error()+"). The server was not restarted.", nil)
		return
	}
	boot, err := p.o.BootID()
	if err != nil || boot == "" {
		p.fail(apitypes.ServerRestartPreparing, "The agent cannot tell one start of the machine from the next. The server was not restarted.", nil)
		return
	}
	// From here on it cannot be cancelled. The record comes first: the machine may be gone right after the request.
	asked := p.now()
	if !p.advance(apitypes.ServerRestartPreparing, func(r *record) {
		r.State, r.RestartedAt, r.BootID, r.Before, r.Message = apitypes.ServerRestartRestarting, asked, boot, before, "The server is restarting."
	}) {
		return
	}
	p.o.Audit("server.restarting", "the restart planned by "+orSomebody(p.state().RequestedBy))
	if err := selfupdate.WriteJSON(p.o.Dir, RequestName, 0o644, Request{RequestedAt: *asked}); err != nil {
		p.fail(apitypes.ServerRestartRestarting, "The host could not be asked to restart ("+err.Error()+").", nil)
	}
}

func orSomebody(who string) string {
	if who == "" {
		return "an operator"
	}
	return who
}

// obstacle returns once nothing runs and the databases are backed up, else with the sentence that says why it cannot be.
func (p *Planner) obstacle(ctx context.Context) string {
	if why := p.busy(ctx); why != "" {
		return why
	}
	if p.state().SkipBackups {
		return ""
	}
	p.advance(apitypes.ServerRestartPreparing, func(r *record) { r.Message = "Backing the databases up." })
	n, err := p.o.Backup(ctx)
	if err != nil {
		return "A backup failed: " + err.Error() + "."
	}
	if n == 0 {
		return ""
	}
	// The backups took a while: something may have started since.
	return p.busy(ctx)
}

// busy waits until no work is under way. It says what still runs when the time is up.
func (p *Planner) busy(ctx context.Context) string {
	for {
		work, err := p.o.Working(ctx)
		if err == nil && len(work) == 0 {
			return ""
		}
		select {
		case <-ctx.Done():
			if err != nil {
				return "What runs could not be read: " + err.Error() + "."
			}
			return "Still running after an hour: " + strings.Join(work, ", ") + "."
		case <-time.After(p.o.Poll):
		}
	}
}

// follow waits for the machine to go down, or finds that it did.
func (p *Planner) follow(ctx context.Context, rec record) {
	boot, err := p.o.BootID()
	if err == nil && boot != rec.BootID {
		p.advance(apitypes.ServerRestartRestarting, func(r *record) {
			r.State, r.BackAt, r.Message = apitypes.ServerRestartChecking, p.now(), "The server is back. Waiting for its services."
		})
		return
	}
	if rec.RestartedAt == nil || p.o.Now().Sub(*rec.RestartedAt) > ObeyWithin {
		// A request the host did not take must not be found by a unit that starts later.
		_ = os.Remove(filepath.Join(p.o.Dir, RequestName))
		p.fail(apitypes.ServerRestartRestarting, "The host did not restart. See `journalctl -u "+strings.TrimSuffix(ServiceUnit, ".service")+"` on the server.", nil)
		return
	}
	p.sleep(ctx, p.o.Poll)
}

// check waits for the services that ran before.
func (p *Planner) check(ctx context.Context, rec record) {
	running, err := p.o.Running(ctx)
	var missing []string
	for _, s := range rec.Before {
		if !slices.Contains(running, s) {
			missing = append(missing, s)
		}
	}
	if err == nil && len(missing) == 0 {
		p.finish(rec)
		return
	}
	if rec.BackAt == nil || p.o.Now().Sub(*rec.BackAt) > ReturnWithin {
		why := "Not back 10 minutes after the restart: " + strings.Join(missing, ", ") + "."
		if err != nil {
			why = "The server restarted, but the state of its services cannot be read: " + err.Error() + "."
		}
		p.fail(apitypes.ServerRestartChecking, why, missing)
		return
	}
	p.sleep(ctx, p.o.Poll)
}

func (p *Planner) finish(rec record) {
	end := p.now()
	msg := "The server restarted."
	switch n := len(rec.Before); {
	case n == 1:
		msg = "The server restarted. Its service runs again"
	case n > 1:
		msg = fmt.Sprintf("The server restarted. Its %d services run again", n)
	}
	if len(rec.Before) > 0 {
		msg += ", " + end.Sub(*rec.RestartedAt).String() + " after it went down."
	}
	if !p.advance(apitypes.ServerRestartChecking, func(r *record) {
		r.State, r.FinishedAt, r.Message = apitypes.ServerRestartDone, end, msg
	}) {
		return
	}
	p.o.Log.Info("the server was restarted", "services", len(rec.Before))
	p.o.Audit("server.restarted", msg)
	p.o.Emit(notify.Event{Type: notify.EventServerRestarted, Severity: notify.SeverityInfo, Time: *end, Title: "The server was restarted", Message: msg})
}

// fail ends the restart. The severity follows what it left: a machine that was not touched is a warning, services that did
// not come back are critical.
func (p *Planner) fail(from apitypes.ServerRestartState, msg string, missing []string) {
	end := p.now()
	if !p.advance(from, func(r *record) {
		r.State, r.FinishedAt, r.Message, r.Missing = apitypes.ServerRestartFailed, end, msg, missing
	}) {
		return
	}
	title, severity := "The planned restart did not happen", notify.SeverityWarning
	if from == apitypes.ServerRestartChecking {
		title, severity = "Not everything came back after the restart", notify.SeverityCritical
	}
	p.o.Log.Warn("the restart of the server failed", "why", msg)
	p.o.Audit("server.restart_failed", msg)
	p.o.Emit(notify.Event{Type: notify.EventServerRestartFailed, Severity: severity, Time: *end, Title: title, Message: msg})
}
