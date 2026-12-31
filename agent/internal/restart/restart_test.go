package restart

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/selfupdate"
)

// machine is the server around a Planner: what it runs, and what the host does with a request.
type machine struct {
	t   *testing.T
	dir string

	mu        sync.Mutex
	boot      string
	work      []string
	running   []string
	backupErr error
	backups   int
	events    []string
	planner   *Planner
	stop      func()
}

func newMachine(t *testing.T) *machine {
	t.Helper()
	m := &machine{t: t, dir: t.TempDir(), boot: "boot-1", running: []string{"shop/web/production", "shop/api/production"}}
	if err := os.WriteFile(filepath.Join(m.dir, "unit"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	return m
}

func (m *machine) set(change func()) {
	m.mu.Lock()
	defer m.mu.Unlock()
	change()
}

// start starts the agent; stopAgent ends it.
func (m *machine) start() {
	m.planner = New(Options{
		Dir: m.dir, Unit: filepath.Join(m.dir, "unit"),
		BootID:  func() (string, error) { m.mu.Lock(); defer m.mu.Unlock(); return m.boot, nil },
		Working: func(context.Context) ([]string, error) { m.mu.Lock(); defer m.mu.Unlock(); return m.work, nil },
		Backup: func(context.Context) (int, error) {
			m.mu.Lock()
			defer m.mu.Unlock()
			m.backups++
			return 1, m.backupErr
		},
		Running: func(context.Context) ([]string, error) {
			m.mu.Lock()
			defer m.mu.Unlock()
			return slices.Clone(m.running), nil
		},
		Emit: func(e notify.Event) {
			m.mu.Lock()
			defer m.mu.Unlock()
			m.events = append(m.events, e.Type+" "+string(e.Severity))
		},
		Audit: func(string, string) {},
		Log:   slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); m.planner.Run(ctx) }()
	m.stop = func() { cancel(); <-done }
}

func (m *machine) plan(in time.Duration, skip bool) {
	m.t.Helper()
	at := time.Now().Add(in)
	if _, err := m.planner.Plan(apitypes.ServerRestartRequest{At: &at, SkipBackups: skip}, "ada"); err != nil {
		m.t.Fatal(err)
	}
}

// asked takes the request like the host does.
func (m *machine) asked() bool {
	m.t.Helper()
	b, err := os.ReadFile(filepath.Join(m.dir, RequestName))
	if errors.Is(err, os.ErrNotExist) {
		return false
	}
	var r Request
	if err != nil || json.Unmarshal(b, &r) != nil || r.CheckFresh(time.Now()) != nil {
		m.t.Fatalf("a request the host would refuse: %s, %v", b, err)
	}
	_ = os.Remove(filepath.Join(m.dir, RequestName))
	return true
}

func (m *machine) want(state apitypes.ServerRestartState, message string) apitypes.ServerRestart {
	m.t.Helper()
	synctest.Wait()
	v := m.planner.View()
	if v.State != state || !strings.Contains(v.Message, message) {
		m.t.Fatalf("%s %q, want %s %q", v.State, v.Message, state, message)
	}
	return v
}

func (m *machine) wantEvents(want ...string) {
	m.t.Helper()
	m.mu.Lock()
	defer m.mu.Unlock()
	if !slices.Equal(m.events, want) {
		m.t.Fatalf("events %q, want %q", m.events, want)
	}
}

func run(t *testing.T, f func(*testing.T, *machine)) {
	t.Helper()
	synctest.Test(t, func(t *testing.T) {
		m := newMachine(t)
		m.start()
		defer func() { m.stop() }()
		f(t, m)
	})
}

func TestAPlannedRestartWaitsBacksUpRestartsAndChecks(t *testing.T) {
	run(t, func(t *testing.T, m *machine) {
		m.set(func() { m.work = []string{"the deployment of shop/web/production"} })
		m.plan(3*time.Hour, false)
		time.Sleep(3*time.Hour - time.Second)
		m.want(apitypes.ServerRestartScheduled, "")
		time.Sleep(10 * time.Minute)
		m.want(apitypes.ServerRestartPreparing, "Waiting")
		if m.asked() || m.backups != 0 {
			t.Fatal("it did not wait for the deployment")
		}
		m.set(func() { m.work = nil })
		time.Sleep(time.Minute)
		m.want(apitypes.ServerRestartRestarting, "")
		if !m.asked() || m.backups != 1 {
			t.Fatalf("not asked of the host, or not backed up (%d)", m.backups)
		}
		if _, err := m.planner.Cancel(); err == nil {
			t.Error("cancelled a machine that goes down")
		}

		// The machine goes down and comes back with one service of two.
		m.stop()
		time.Sleep(40 * time.Second)
		m.set(func() { m.boot, m.running = "boot-2", []string{"shop/api/production"} })
		m.start()
		time.Sleep(time.Minute)
		m.want(apitypes.ServerRestartChecking, "")
		m.wantEvents()
		m.set(func() { m.running = append(m.running, "shop/web/production", "shop/new/production") })
		time.Sleep(time.Minute)
		if v := m.want(apitypes.ServerRestartDone, "Its 2 services run again"); v.FinishedAt == nil || v.RequestedBy != "ada" {
			t.Errorf("%+v", v)
		}
		m.wantEvents("server.restarted info")

		// It happened once: nothing is asked again, by this agent or the next.
		m.stop()
		m.start()
		time.Sleep(24 * time.Hour)
		m.want(apitypes.ServerRestartDone, "")
		if m.asked() {
			t.Fatal("restarted twice")
		}
	})
}

func TestTheServerIsNotRestarted(t *testing.T) {
	for name, c := range map[string]struct {
		with   func(*machine)
		during func(*machine)
		why    string
	}{
		"a backup fails":     {with: func(m *machine) { m.backupErr = errors.New("shop/db/production: disk full") }, why: "A backup failed: shop/db/production: disk full. The server was not restarted."},
		"work does not end":  {with: func(m *machine) { m.work = []string{"the run of shop/report/production"} }, why: "Still running after an hour: the run of shop/report/production."},
		"the agent was off":  {during: func(m *machine) { m.stop(); time.Sleep(2 * time.Hour); m.start() }, why: "was not running at the time planned"},
		"the agent restarts": {with: func(m *machine) { m.work = []string{"a build"} }, during: func(m *machine) { time.Sleep(65 * time.Minute); m.stop(); m.start() }, why: "stopped while it prepared"},
	} {
		t.Run(name, func(t *testing.T) {
			run(t, func(t *testing.T, m *machine) {
				if c.with != nil {
					m.set(func() { c.with(m) })
				}
				m.plan(time.Hour, false)
				synctest.Wait()
				if c.during != nil {
					c.during(m)
				}
				time.Sleep(3 * time.Hour)
				m.want(apitypes.ServerRestartFailed, c.why)
				if m.asked() {
					t.Fatal("the host was asked to restart")
				}
				m.wantEvents("server.restart_failed warning")
			})
		})
	}
}

func TestAHostThatDoesNotObeyAndAServiceThatDoesNotComeBack(t *testing.T) {
	run(t, func(t *testing.T, m *machine) {
		m.plan(0, true)
		time.Sleep(5 * time.Minute)
		m.want(apitypes.ServerRestartRestarting, "")
		if m.backups != 0 {
			t.Error("backed up although it was asked not to")
		}
		time.Sleep(10 * time.Minute)
		m.want(apitypes.ServerRestartFailed, "The host did not restart")
		if _, err := os.Stat(filepath.Join(m.dir, RequestName)); !errors.Is(err, os.ErrNotExist) {
			t.Error("the request is still there for a unit that starts later")
		}

		m.plan(0, true)
		time.Sleep(10 * time.Second)
		m.set(func() { m.boot, m.running = "boot-2", []string{"shop/api/production"} })
		time.Sleep(11 * time.Minute)
		if v := m.want(apitypes.ServerRestartFailed, "Not back 10 minutes after"); !slices.Equal(v.Missing, []string{"shop/web/production"}) {
			t.Errorf("missing %q", v.Missing)
		}
		m.wantEvents("server.restart_failed warning", "server.restart_failed critical")
	})
}

func TestPlanAndCancel(t *testing.T) {
	run(t, func(t *testing.T, m *machine) {
		var refused *Refused
		var invalid *Invalid
		if _, err := m.planner.Cancel(); !errors.As(err, &refused) {
			t.Errorf("cancel with no plan: %v", err)
		}
		for _, in := range []time.Duration{-time.Hour, 32 * 24 * time.Hour} {
			at := time.Now().Add(in)
			if _, err := m.planner.Plan(apitypes.ServerRestartRequest{At: &at}, ""); !errors.As(err, &invalid) {
				t.Errorf("in %s: %v", in, err)
			}
		}
		// The second plan replaces the first.
		m.plan(time.Hour, false)
		m.plan(5*time.Hour, false)
		time.Sleep(2 * time.Hour)
		m.want(apitypes.ServerRestartScheduled, "")
		if _, err := m.planner.Cancel(); err != nil {
			t.Fatal(err)
		}
		time.Sleep(12 * time.Hour)
		m.want(apitypes.ServerRestartCancelled, "")

		// Cancelled while it waits for a build.
		m.set(func() { m.work = []string{"a build"} })
		m.plan(0, false)
		time.Sleep(time.Minute)
		m.want(apitypes.ServerRestartPreparing, "")
		at := time.Now().Add(time.Hour)
		if _, err := m.planner.Plan(apitypes.ServerRestartRequest{At: &at}, ""); !errors.As(err, &refused) {
			t.Errorf("planned over one under way: %v", err)
		}
		if _, err := m.planner.Cancel(); err != nil {
			t.Fatal(err)
		}
		m.set(func() { m.work = nil })
		time.Sleep(2 * time.Hour)
		m.want(apitypes.ServerRestartCancelled, "")
		if m.asked() {
			t.Fatal("restarted although it was cancelled")
		}
		m.wantEvents()

		_ = os.Remove(filepath.Join(m.dir, "unit"))
		if v := m.planner.View(); v.Available {
			t.Error("available without the host's unit")
		}
		if _, err := m.planner.Plan(apitypes.ServerRestartRequest{}, ""); !errors.As(err, &refused) || !strings.Contains(err.Error(), "install --upgrade") {
			t.Errorf("without the host's unit: %v", err)
		}
	})
}

func TestADamagedRecordIsForgotten(t *testing.T) {
	run(t, func(t *testing.T, m *machine) {
		m.stop()
		if err := selfupdate.WriteJSON(m.dir, StateName, 0o600, "x"); err != nil {
			t.Fatal(err)
		}
		m.start()
		m.want(apitypes.ServerRestartIdle, "")
	})
}
