package install

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/selfupdate"
)

// ExitRolledBack is the exit status of `install --upgrade` when the new version did not come up and the previous one was
// put back (its binary, unit, settings and database copy). `apply-update` reads it to tell a rolled-back update from a
// failed one. Any other non-zero status is a failure that was not rolled back or could not be.
const ExitRolledBack = 75

// ErrRolledBack is what an install that restored the previous version wraps (errors.Is). The message of the error that
// carries it is the one of the failure that caused the return.
var ErrRolledBack = errors.New("the previous version was restored")

// rolledBack is an install failure after which the previous version runs again.
type rolledBack struct{ err error }

func (e rolledBack) Error() string        { return e.err.Error() }
func (e rolledBack) Unwrap() error        { return e.err }
func (e rolledBack) Is(target error) bool { return target == ErrRolledBack }

// The lines of an install's progress that apply-update reads to tell its phase.
const (
	logStarting    = "starting the service"
	logRestoring   = "the new version did not start: restoring the previous one"
	updateTimeout  = "20min"
	updateLockFile = "run/keelson-agent-update.lock"
)

func (p Paths) UpdateDir() string      { return filepath.Join(p.DataDir(), selfupdate.Dir) }
func (p Paths) UpdateStaged() string   { return filepath.Join(p.UpdateDir(), selfupdate.StagedName) }
func (p Paths) UpdateRequest() string  { return filepath.Join(p.UpdateDir(), selfupdate.RequestName) }
func (p Paths) UpdateStatus() string   { return filepath.Join(p.UpdateDir(), selfupdate.StatusName) }
func (p Paths) UpdateLog() string      { return filepath.Join(p.UpdateDir(), selfupdate.LogName) }
func (p Paths) UpdatePathUnit() string { return p.at("etc/systemd/system/" + selfupdate.PathUnit) }
func (p Paths) UpdateServiceUnit() string {
	return p.at("etc/systemd/system/" + selfupdate.ServiceUnit)
}
func (p Paths) updateLock() string { return p.at(updateLockFile) }

// renderUpdatePathUnit builds the unit that starts the updater when the agent leaves a request. It is root's: the agent
// can write the file it watches, which is all it can do with it.
func renderUpdatePathUnit() string {
	return fmt.Sprintf(`# Managed by keelson-agent install: changes may be overwritten when the agent is upgraded.
[Unit]
Description=Keelson agent update requests
Documentation=https://github.com/0x2u/keelson

[Path]
PathExists=/var/lib/keelson/%[1]s/%[2]s
Unit=%[3]s

[Install]
WantedBy=multi-user.target
`, selfupdate.Dir, selfupdate.RequestName, selfupdate.ServiceUnit)
}

// renderUpdateServiceUnit builds the unit that installs what the agent staged. It runs the installed binary as root, once
// per request, and is given time for an install that waits for the agent's drain (up to 180 s) and a health check twice
// (the new version, then the previous one after a return).
func renderUpdateServiceUnit() string {
	return fmt.Sprintf(`# Managed by keelson-agent install: changes may be overwritten when the agent is upgraded.
[Unit]
Description=Keelson agent update
Documentation=https://github.com/0x2u/keelson

[Service]
Type=oneshot
User=root
ExecStart=/usr/local/bin/keelson-agent apply-update
TimeoutStartSec=%s
`, updateTimeout)
}

// ensureUpdater makes what the agent needs to ask for an update: the directory it leaves the binary and its request in,
// and the two units (loaded by the daemon-reload that follows; enableUpdater turns them on).
func ensureUpdater(sys System, p Paths) error {
	if err := mkdir(sys, p.UpdateDir(), 0o750, ServiceUser, ServiceUser); err != nil {
		return err
	}
	if err := put(sys, p.UpdatePathUnit(), []byte(renderUpdatePathUnit()), 0o644, "", ""); err != nil {
		return err
	}
	return put(sys, p.UpdateServiceUnit(), []byte(renderUpdateServiceUnit()), 0o644, "", "")
}

// enableUpdater starts watching for requests. It is not restarted when it runs already: an update in progress is made by
// this very unit. A failure is not the install's: the agent runs, and says its updater is not there.
func enableUpdater(sys System, log func(string, ...any)) error {
	if err := sys.Systemctl("enable", "--now", selfupdate.PathUnit); err != nil {
		log("could not start the updater (%s): %v. The agent works; it cannot update itself until it runs", selfupdate.PathUnit, err)
		return err
	}
	return nil
}

// dropUpdater removes the updater's units when an upgrade is undone and the previous version had none: a binary from
// before this feature has no `apply-update` for the unit to run. The path unit is stopped first; the service is not,
// because it may be the one running.
func dropUpdater(sys System, p Paths, hadUpdater bool) {
	if hadUpdater {
		return
	}
	_ = sys.Systemctl("disable", "--now", selfupdate.PathUnit)
	_ = os.Remove(p.UpdatePathUnit())
	_ = os.Remove(p.UpdateServiceUnit())
}

// Exec runs a program for ApplyUpdate. It returns what the program wrote to standard output and its exit status; stderr
// is copied to w. err is set when the program could not be run at all.
type Exec func(ctx context.Context, stderr io.Writer, name string, args ...string) (stdout []byte, status int, err error)

// HostExec runs the program on this machine.
func HostExec(ctx context.Context, stderr io.Writer, name string, args ...string) ([]byte, int, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, stderr
	err := cmd.Run()
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return out.Bytes(), exit.ExitCode(), nil
	}
	return out.Bytes(), 0, err
}

// ApplyOptions configure ApplyUpdate.
type ApplyOptions struct {
	// Root is the filesystem root; empty means "/".
	Root string
	Sys  System
	Exec Exec
	Now  func() time.Time
}

// ApplyUpdate is `keelson-agent apply-update`, run as root by the updater's unit: it installs the binary the agent staged
// and asked for in its update directory, with the install's own return to the previous version when the new one does not
// come up. It reports on status.json at each phase, so the dashboard can follow it across the restart of the agent.
//
// Everything in the update directory was written by the agent, which is not root, so nothing in it is trusted or run:
//
//   - The request is read without following a link, with a size cap, and deleted before any work, so that an update that
//     fails (or kills this process) is not started again by the path unit.
//   - The staged binary is copied to a file only root can write, next to the installed one, hashing it on the way; the
//     digest must be the one asked for. Only the copy is ever run, first with `version` (it must be the version asked
//     for, and newer than the installed one), then with `install --upgrade`, which is the new version's own install.
//   - The install's standard output (it prints connection secrets for a direct server) is dropped; only its progress is
//     kept, in update.log.
//
// It returns nil when the outcome, failed or not, was recorded in the status; an error only when nothing could be.
func ApplyUpdate(ctx context.Context, o ApplyOptions) error {
	if o.Root == "" {
		o.Root = "/"
	}
	if o.Sys == nil {
		o.Sys = HostSystem()
	}
	if o.Exec == nil {
		o.Exec = HostExec
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	p := Paths{o.Root}

	unlock, err := lockUpdate(p)
	if err != nil {
		return err
	}
	defer unlock()
	// Whatever the outcome, the binary the agent staged is not kept.
	defer os.Remove(p.UpdateStaged())

	req, err := takeRequest(p)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil // nothing was asked: another run took it
		}
		u := &update{p: p, o: o, st: selfupdate.Status{State: apitypes.AgentUpdateRunning, Phase: selfupdate.PhaseVerifying}}
		started := o.Now().UTC()
		u.st.StartedAt = &started
		return u.finish(apitypes.AgentUpdateFailed, "The update request could not be read ("+err.Error()+"). Ask for the update again from the dashboard.")
	}

	u := &update{p: p, o: o, req: req}
	started := o.Now().UTC()
	u.st = selfupdate.Status{State: apitypes.AgentUpdateRunning, Phase: selfupdate.PhaseVerifying, To: req.Version, StartedAt: &started}
	logf, err := u.openLog()
	if err != nil {
		return u.finish(apitypes.AgentUpdateFailed, "The update log could not be created ("+err.Error()+"): check the permissions of "+displayPath(o.Root, p.UpdateDir())+".")
	}
	defer logf.Close()
	u.log = logf
	u.logf("update to %s requested; this is %s", req.Version, o.Now().UTC().Format(time.RFC3339))
	return u.run(ctx)
}

// update is one run of ApplyUpdate.
type update struct {
	p   Paths
	o   ApplyOptions
	req selfupdate.Request
	st  selfupdate.Status
	log io.Writer
}

func (u *update) logf(format string, args ...any) {
	if u.log != nil {
		fmt.Fprintf(u.log, "keelson-update: "+format+"\n", args...)
	}
}

// phase records where the update is.
func (u *update) phase(name string) {
	u.st.Phase = name
	u.write()
}

func (u *update) write() {
	if err := selfupdate.WriteJSON(u.p.UpdateDir(), selfupdate.StatusName, 0o644, u.st); err != nil {
		u.logf("could not write the status: %v", err)
	}
}

// finish records the end of the update. The returned error is only for the case where even that could not be written.
func (u *update) finish(state apitypes.AgentUpdateState, message string) error {
	end := u.o.Now().UTC()
	u.st.State, u.st.Message, u.st.FinishedAt = state, message, &end
	if state == apitypes.AgentUpdateDone {
		u.st.Phase = selfupdate.PhaseDone
	}
	u.logf("%s: %s", state, message)
	return selfupdate.WriteJSON(u.p.UpdateDir(), selfupdate.StatusName, 0o644, u.st)
}

func (u *update) fail(message string) error { return u.finish(apitypes.AgentUpdateFailed, message) }

func (u *update) run(ctx context.Context) error {
	p, o := u.p, u.o
	u.write()

	if !selfupdate.ValidSHA256(u.req.SHA256) {
		return u.fail("The request carries no valid sha256. Ask for the update again from the dashboard.")
	}
	if !fileExists(p.Binary()) {
		return u.fail("The agent is not installed under " + displayPath(o.Root, p.Binary()) + ".")
	}
	// The installed binary says what version this is: the unit runs it, so it is the one that will be replaced.
	raw, status, err := o.Exec(ctx, u.log, p.Binary(), "version")
	if err != nil || status != 0 {
		return u.fail("The installed agent does not report its version, so the update was not started. Run `sudo keelson-agent install --upgrade` with the new binary on the server.")
	}
	u.st.From = strings.TrimSpace(string(raw))
	if err := selfupdate.CheckForward(u.req.Version, u.st.From); err != nil {
		return u.fail("The update was refused: " + err.Error() + ".")
	}
	u.write()

	copyPath, err := u.copyStaged()
	if err != nil {
		return u.fail(err.Error())
	}
	defer os.Remove(copyPath)

	raw, status, err = o.Exec(ctx, u.log, copyPath, "version")
	if got := strings.TrimSpace(string(raw)); err != nil || status != 0 || got != u.req.Version {
		return u.fail(fmt.Sprintf("The binary does not report the version it was sent as (%s): it was not installed.", u.req.Version))
	}

	u.phase(selfupdate.PhaseInstalling)
	args := []string{"install", "--upgrade"}
	if o.Root != "/" {
		args = append(args, "--root", o.Root)
	}
	u.logf("running the new binary's install --upgrade")
	// The install's standard output is dropped: for a direct server it is the connection bundle, secrets included.
	_, status, err = o.Exec(ctx, &phaseWriter{w: u.log, onLine: u.onInstallLine}, copyPath, args...)
	switch {
	case err != nil:
		return u.fail("The new binary could not be run (" + err.Error() + "): the agent was not changed.")
	case status == 0:
		return u.finish(apitypes.AgentUpdateDone, fmt.Sprintf("Updated from %s to %s.", u.st.From, u.req.Version))
	case status == ExitRolledBack:
		return u.finish(apitypes.AgentUpdateRolledBack, fmt.Sprintf("The new version did not come up, so %s runs again. See %s on the server for why.", u.st.From, displayPath(o.Root, p.UpdateLog())))
	}
	return u.fail(fmt.Sprintf("The install stopped (exit status %d) and the previous version could not be confirmed. See %s, then run `journalctl -u keelson-agent` and `sudo keelson-agent install --upgrade` on the server.", status, displayPath(o.Root, p.UpdateLog())))
}

// onInstallLine moves the phase along what the install reports.
func (u *update) onInstallLine(line string) {
	switch {
	case strings.Contains(line, logRestoring):
		u.phase(selfupdate.PhaseRollingBack)
	case strings.Contains(line, logStarting):
		u.phase(selfupdate.PhaseStarting)
	}
}

// phaseWriter copies an install's progress to the log and calls onLine for each complete line.
type phaseWriter struct {
	w      io.Writer
	onLine func(string)
	buf    []byte
}

func (pw *phaseWriter) Write(b []byte) (int, error) {
	if pw.w != nil {
		if _, err := pw.w.Write(b); err != nil {
			return 0, err
		}
	}
	pw.buf = append(pw.buf, b...)
	for {
		i := bytes.IndexByte(pw.buf, '\n')
		if i < 0 {
			break
		}
		pw.onLine(string(pw.buf[:i]))
		pw.buf = pw.buf[i+1:]
	}
	if len(pw.buf) > 4096 {
		pw.buf = nil
	}
	return len(b), nil
}

// lockUpdate takes the lock that keeps two updates from running at once. It lives outside the update directory, which
// the agent can write.
func lockUpdate(p Paths) (unlock func(), err error) {
	if err := os.MkdirAll(filepath.Dir(p.updateLock()), 0o755); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(p.updateLock(), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, errors.New("another update is running")
	}
	return func() { f.Close() }, nil
}

// takeRequest reads the request and deletes it. A link is not followed (it is removed, itself), and a request that is not
// a regular file of a sane size is refused: in every case it is gone when this returns.
func takeRequest(p Paths) (selfupdate.Request, error) {
	var req selfupdate.Request
	path := p.UpdateRequest()
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			_ = os.Remove(path)
			return req, errors.New("it is not a regular file")
		}
		return req, err
	}
	defer f.Close()
	// Deleted first: a failing update must not make the path unit start it again.
	if err := os.Remove(path); err != nil {
		return req, err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return req, errors.New("it is not a regular file")
	}
	b, err := io.ReadAll(io.LimitReader(f, selfupdate.MaxRequestBytes+1))
	if err != nil {
		return req, err
	}
	if len(b) > selfupdate.MaxRequestBytes {
		return req, errors.New("it is too large")
	}
	if err := json.Unmarshal(b, &req); err != nil {
		return selfupdate.Request{}, errors.New("it is not valid")
	}
	return req, nil
}

// openLog creates update.log new, readable by the agent's group: an old one, or a link in its place, is removed first.
func (u *update) openLog() (*os.File, error) {
	path := u.p.UpdateLog()
	_ = os.Remove(path)
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0o640)
	if err != nil {
		return nil, err
	}
	if err := f.Chmod(0o640); err != nil {
		f.Close()
		return nil, err
	}
	if err := u.o.Sys.Chown(path, "root", ServiceUser); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

// copyStaged copies the staged binary to a root-owned executable next to the installed one and checks its digest, which is
// computed over what was written. It returns the copy's path; on error nothing is left behind.
func (u *update) copyStaged() (string, error) {
	src, err := os.OpenFile(u.p.UpdateStaged(), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", errors.New("The staged binary is missing, so nothing was installed. Ask for the update again from the dashboard.")
	}
	defer src.Close()
	if info, err := src.Stat(); err != nil || !info.Mode().IsRegular() {
		return "", errors.New("The staged binary is not a regular file, so nothing was installed.")
	}
	tmp, err := os.CreateTemp(filepath.Dir(u.p.Binary()), ".keelson-agent-update-*")
	if err != nil {
		return "", fmt.Errorf("The binary could not be copied next to the installed one (%v): nothing was installed.", err)
	}
	ok := false
	defer func() {
		if !ok {
			tmp.Close()
			os.Remove(tmp.Name())
		}
	}()
	sum := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, sum), io.LimitReader(src, selfupdate.MaxBinaryBytes+1))
	if err != nil {
		return "", fmt.Errorf("The binary could not be copied (%v): nothing was installed.", err)
	}
	if n > selfupdate.MaxBinaryBytes {
		return "", errors.New("The staged binary is larger than an agent can be, so nothing was installed.")
	}
	if hex.EncodeToString(sum.Sum(nil)) != u.req.SHA256 {
		return "", errors.New("The staged binary is not the one that was asked for (its sha256 differs), so nothing was installed. Ask for the update again from the dashboard.")
	}
	if err := tmp.Chmod(0o755); err != nil {
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	ok = true
	return tmp.Name(), nil
}
