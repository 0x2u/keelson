package install

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/selfupdate"
)

const bundleSecret = "CONNECTION-BUNDLE-SECRET"

// updater is an installed agent at v0.6.0 with a staged binary and a request for another version, and a stand-in for
// running programs: the installed binary and the copy answer `version`, the copy's `install --upgrade` has a status.
type updater struct {
	*rig
	p      Paths
	staged []byte
	// installed and reported are what the installed binary and the copy print for `version`.
	installed, reported string
	installStatus       int
	installErr          error
	calls               []string
	// seen records what status.json said, and whether the request was still there, at each call.
	phases        []string
	requestThere  []bool
	copiesAtCalls []int
}

func newUpdater(t *testing.T) *updater {
	t.Helper()
	r := newRig(t)
	r.install()
	u := &updater{rig: r, p: Paths{r.root}, staged: []byte("\x7fELF new agent build"), installed: "v0.6.0", reported: "v0.7.0"}
	return u
}

func (u *updater) request(version string, content []byte) {
	u.t.Helper()
	if err := os.WriteFile(u.p.UpdateStaged(), u.staged, 0o644); err != nil {
		u.t.Fatal(err)
	}
	sum := sha256.Sum256(content)
	err := selfupdate.WriteJSON(u.p.UpdateDir(), selfupdate.RequestName, 0o644, selfupdate.Request{Version: version, SHA256: hex.EncodeToString(sum[:]), RequestedAt: time.Now()})
	if err != nil {
		u.t.Fatal(err)
	}
}

func (u *updater) exec(_ context.Context, stderr io.Writer, name string, args ...string) ([]byte, int, error) {
	u.calls = append(u.calls, filepath.Base(name)+" "+strings.Join(args, " "))
	u.requestThere = append(u.requestThere, exists(u.p.UpdateRequest()))
	if name == u.p.Binary() {
		return []byte(u.installed + "\n"), 0, nil
	}
	if !strings.HasPrefix(filepath.Base(name), ".keelson-agent-update-") || filepath.Dir(name) != filepath.Dir(u.p.Binary()) {
		u.t.Errorf("ran %s: only the installed binary and the root-owned copy may run", name)
	}
	if args[0] == "version" {
		return []byte(u.reported + "\n"), 0, nil
	}
	// install --upgrade: progress on stderr, the bundle on stdout.
	for _, line := range []string{"keelson: installing the agent", "keelson: " + logStarting} {
		fmt.Fprintln(stderr, line)
		u.phases = append(u.phases, u.status().Phase)
	}
	return []byte(bundleSecret), u.installStatus, u.installErr
}

func (u *updater) status() selfupdate.Status {
	return selfupdate.ReadStatus(u.p.UpdateDir(), time.Now())
}

func (u *updater) apply() error {
	u.t.Helper()
	return ApplyUpdate(context.Background(), ApplyOptions{Root: u.root, Sys: u.sys, Exec: u.exec})
}

func (u *updater) leftovers() []string {
	var left []string
	for _, dir := range []string{filepath.Dir(u.p.Binary()), u.p.UpdateDir()} {
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			if strings.HasPrefix(e.Name(), ".keelson-agent-update-") || e.Name() == selfupdate.StagedName || e.Name() == selfupdate.RequestName || strings.Contains(e.Name(), ".tmp-") {
				left = append(left, e.Name())
			}
		}
	}
	return left
}

func TestAnUpdateInstallsTheStagedBinaryThroughTheNewBinariesOwnInstall(t *testing.T) {
	u := newUpdater(t)
	u.request("v0.7.0", u.staged)
	if err := u.apply(); err != nil {
		t.Fatal(err)
	}
	st := u.status()
	if st.State != apitypes.AgentUpdateDone || st.Phase != selfupdate.PhaseDone || st.From != "v0.6.0" || st.To != "v0.7.0" || st.StartedAt == nil || st.FinishedAt == nil {
		t.Errorf("status: %+v", st)
	}
	if len(u.calls) != 3 || u.calls[0] != "keelson-agent version" || !strings.HasPrefix(u.calls[1], ".keelson-agent-update-") || !strings.HasSuffix(u.calls[1], " version") || !strings.HasSuffix(u.calls[2], " install --upgrade --root "+u.root) {
		t.Errorf("want the installed version, the copy's version and the copy's install: %v", u.calls)
	}
	// The request was gone before the first program ran, so a crash cannot make the path unit start the update again.
	for i, there := range u.requestThere {
		if there {
			t.Errorf("the request still existed at call %d (%s)", i, u.calls[i])
		}
	}
	if strings.Join(u.phases, ",") != selfupdate.PhaseInstalling+","+selfupdate.PhaseStarting {
		t.Errorf("phases during the install: %v", u.phases)
	}
	if left := u.leftovers(); len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
	log, err := os.ReadFile(u.p.UpdateLog())
	if err != nil || !strings.Contains(string(log), "installing the agent") {
		t.Errorf("the install's progress belongs in the log: %v %q", err, log)
	}
	if strings.Contains(string(log), bundleSecret) {
		t.Error("the install's standard output is the connection bundle: it must not reach the log the agent can read")
	}
	if got := mode(t, u.p.UpdateLog()); got != 0o640 || u.sys.owners[u.p.UpdateLog()] != "root:keelson" {
		t.Errorf("log mode %o owner %s", got, u.sys.owners[u.p.UpdateLog()])
	}
}

func TestAnUpdateRefusedBeforeInstallingChangesNothing(t *testing.T) {
	cases := []struct {
		name string
		set  func(u *updater)
		want string
	}{
		{"the copy reports another version", func(u *updater) { u.reported = "v0.7.1" }, "does not report the version"},
		{"the staged file is not the one that was asked for", func(u *updater) { u.staged = []byte("\x7fELF something else") }, "sha256 differs"},
		{"the same version", func(u *updater) { u.installed = "v0.7.0" }, "runs already"},
		{"an older version", func(u *updater) { u.installed = "v0.8.0" }, "older"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			u := newUpdater(t)
			asked := u.staged
			c.set(u)
			u.request("v0.7.0", asked)
			binBefore := u.read("usr/local/bin/keelson-agent")
			if err := u.apply(); err != nil {
				t.Fatal(err)
			}
			st := u.status()
			if st.State != apitypes.AgentUpdateFailed || !strings.Contains(st.Message, c.want) {
				t.Errorf("status: %+v, want a message with %q", st, c.want)
			}
			for _, call := range u.calls {
				if strings.Contains(call, "install") {
					t.Errorf("nothing may be installed: %v", u.calls)
				}
			}
			if u.read("usr/local/bin/keelson-agent") != binBefore {
				t.Error("the installed binary changed")
			}
			if left := u.leftovers(); len(left) != 0 {
				t.Errorf("left behind: %v", left)
			}
		})
	}
}

func TestADevelopmentBuildAcceptsAnyRelease(t *testing.T) {
	u := newUpdater(t)
	u.installed = "dev"
	u.request("v0.7.0", u.staged)
	if err := u.apply(); err != nil {
		t.Fatal(err)
	}
	if st := u.status(); st.State != apitypes.AgentUpdateDone || st.From != "dev" {
		t.Errorf("status: %+v", st)
	}
}

func TestTheInstallsExitStatusTellsARollbackFromAFailure(t *testing.T) {
	for _, c := range []struct {
		name   string
		status int
		err    error
		want   apitypes.AgentUpdateState
		msg    string
	}{
		{"returned to the previous version", ExitRolledBack, nil, apitypes.AgentUpdateRolledBack, "v0.6.0 runs again"},
		{"another failure", 1, nil, apitypes.AgentUpdateFailed, "exit status 1"},
		{"could not be run", 0, errors.New("exec format error"), apitypes.AgentUpdateFailed, "was not changed"},
	} {
		t.Run(c.name, func(t *testing.T) {
			u := newUpdater(t)
			u.installStatus, u.installErr = c.status, c.err
			u.request("v0.7.0", u.staged)
			if err := u.apply(); err != nil {
				t.Fatal(err)
			}
			st := u.status()
			if st.State != c.want || !strings.Contains(st.Message, c.msg) || st.FinishedAt == nil || st.From != "v0.6.0" {
				t.Errorf("status: %+v", st)
			}
			if left := u.leftovers(); len(left) != 0 {
				t.Errorf("left behind: %v", left)
			}
		})
	}
}

func TestARequestThatIsALinkIsRefusedAndNotFollowed(t *testing.T) {
	u := newUpdater(t)
	// A request that would be valid, but lives elsewhere: following the link would read a file the agent chose.
	elsewhere := filepath.Join(t.TempDir(), "request.json")
	sum := sha256.Sum256(u.staged)
	if err := selfupdate.WriteJSON(filepath.Dir(elsewhere), "request.json", 0o600, selfupdate.Request{Version: "v0.7.0", SHA256: hex.EncodeToString(sum[:]), RequestedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(u.p.UpdateStaged(), u.staged, 0o644)
	if err := os.Symlink(elsewhere, u.p.UpdateRequest()); err != nil {
		t.Fatal(err)
	}
	if err := u.apply(); err != nil {
		t.Fatal(err)
	}
	if st := u.status(); st.State != apitypes.AgentUpdateFailed || !strings.Contains(st.Message, "could not be read") {
		t.Errorf("status: %+v", st)
	}
	if len(u.calls) != 0 {
		t.Errorf("nothing may run: %v", u.calls)
	}
	if _, err := os.Lstat(u.p.UpdateRequest()); err == nil {
		t.Error("the link must be removed, or the path unit starts the update again")
	}
	if _, err := os.Stat(elsewhere); err != nil {
		t.Error("what the link pointed at must be left alone")
	}
}

func TestAMalformedOrOversizedRequestIsDeletedAndReported(t *testing.T) {
	for name, content := range map[string]string{"malformed": "{not json", "oversized": `{"version":"` + strings.Repeat("v", selfupdate.MaxRequestBytes) + `"}`} {
		t.Run(name, func(t *testing.T) {
			u := newUpdater(t)
			if err := os.WriteFile(u.p.UpdateRequest(), []byte(content), 0o644); err != nil {
				t.Fatal(err)
			}
			if err := u.apply(); err != nil {
				t.Fatal(err)
			}
			if st := u.status(); st.State != apitypes.AgentUpdateFailed {
				t.Errorf("status: %+v", st)
			}
			if exists(u.p.UpdateRequest()) || len(u.calls) != 0 {
				t.Errorf("the request must be gone and nothing run: %v", u.calls)
			}
		})
	}
}

func TestApplyingWithNoRequestDoesNothing(t *testing.T) {
	u := newUpdater(t)
	if err := u.apply(); err != nil {
		t.Fatal(err)
	}
	if exists(u.p.UpdateStatus()) || len(u.calls) != 0 {
		t.Errorf("a second run of the unit has nothing to do: %v", u.calls)
	}
}

func TestOnlyOneUpdateRunsAtATime(t *testing.T) {
	u := newUpdater(t)
	u.request("v0.7.0", u.staged)
	unlock, err := lockUpdate(u.p)
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	if err := u.apply(); err == nil || !strings.Contains(err.Error(), "another update") {
		t.Errorf("got %v", err)
	}
	if !exists(u.p.UpdateRequest()) {
		t.Error("a run that did not start must leave the request for the one that runs")
	}
}

func TestTheUpdaterUnitsWatchTheRequestAndRunTheInstalledBinaryAsRoot(t *testing.T) {
	path, service := renderUpdatePathUnit(), renderUpdateServiceUnit()
	for _, want := range []string{"PathExists=/var/lib/keelson/update/request.json", "Unit=keelson-agent-update.service", "WantedBy=multi-user.target"} {
		if !strings.Contains(path, want) {
			t.Errorf("path unit lacks %q:\n%s", want, path)
		}
	}
	for _, want := range []string{"Type=oneshot", "User=root", "ExecStart=/usr/local/bin/keelson-agent apply-update", "TimeoutStartSec=20min"} {
		if !strings.Contains(service, want) {
			t.Errorf("service unit lacks %q:\n%s", want, service)
		}
	}
	// The binary the unit runs is the one that is replaced by the update it runs: nothing may restart this unit's own run.
	if strings.Contains(service, "Restart=") {
		t.Errorf("a oneshot that restarts would run an update twice:\n%s", service)
	}
}

func TestInstallsTheUpdaterAndUninstallRemovesIt(t *testing.T) {
	r := newRig(t)
	r.install()
	p := Paths{r.root}
	for _, f := range []string{p.UpdatePathUnit(), p.UpdateServiceUnit()} {
		if got := mode(t, f); got != 0o644 {
			t.Errorf("%s: mode %o", f, got)
		}
	}
	if got := mode(t, p.UpdateDir()); got != 0o750 || r.sys.owners[p.UpdateDir()] != "keelson:keelson" {
		t.Errorf("update dir: mode %o owner %s", got, r.sys.owners[p.UpdateDir()])
	}
	// An update left unfinished must not be found by a later install.
	r.writeFile("var/lib/keelson/update/request.json", "{}")
	r.writeFile("var/lib/keelson/update/agent.new", "x")
	r.sys.stillActive = false
	if _, err := r.uninstall(false, false); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{p.UpdatePathUnit(), p.UpdateServiceUnit(), p.UpdateRequest(), p.UpdateStaged()} {
		if exists(f) {
			t.Errorf("%s must be removed", f)
		}
	}
	var cmds []string
	for _, c := range r.sys.ctl {
		cmds = append(cmds, strings.Join(c, " "))
	}
	if !strings.Contains(strings.Join(cmds, "|"), "disable --now keelson-agent-update.path") {
		t.Errorf("the path unit must be stopped: %v", cmds)
	}
}

func TestAnUpgradeThatIsUndoneDoesNotLeaveAnUpdaterTheOldBinaryCannotRun(t *testing.T) {
	r := newRig(t)
	r.install()
	p := Paths{r.root}
	// What a server installed before the updater looks like.
	os.Remove(p.UpdatePathUnit())
	os.Remove(p.UpdateServiceUnit())

	r.opts.HealthCheck = func(string, []byte, Leaf) error { return errors.New("connection refused") }
	ctx, cancel := context.WithTimeout(context.Background(), 600*time.Millisecond)
	defer cancel()
	if _, err := Install(ctx, r.opts); !errors.Is(err, ErrRolledBack) {
		t.Fatalf("got %v", err)
	}
	if exists(p.UpdatePathUnit()) || exists(p.UpdateServiceUnit()) {
		t.Error("the previous binary has no apply-update: its updater units must not stay")
	}
}
