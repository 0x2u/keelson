// Package selfupdate is what the agent and the host's updater agree on to replace the agent's binary from the dashboard.
//
// The agent runs as an unprivileged account and cannot replace its own program. It receives the new binary, checks it and
// leaves it with a request in the update directory under its data directory; a root-owned systemd path unit starts
// `keelson-agent apply-update`, which installs it (see package install). The status that command writes in the same
// directory is what the agent reports. Everything in that directory is written by the agent, so the root side treats it as
// untrusted input.
package selfupdate

import (
	"debug/elf"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

// The files of the update directory (<data-dir>/update), and the units of the host's updater.
const (
	// Dir is the update directory's name under the data directory. The agent's account owns it.
	Dir = "update"
	// StagedName is the binary the agent received, waiting for the updater.
	StagedName = "agent.new"
	// RequestName asks the updater to install StagedName. Its appearance starts the updater; the updater deletes it first.
	RequestName = "request.json"
	// StatusName is where the updater says how the update goes (a Status).
	StatusName = "status.json"
	// LogName is the updater's log, written by root and readable by the agent's group.
	LogName = "update.log"

	// PathUnit watches for the request and ServiceUnit installs it.
	PathUnit    = "keelson-agent-update.path"
	ServiceUnit = "keelson-agent-update.service"
)

// Limits.
const (
	// MaxBinaryBytes bounds the agent binary: a release is about 30 MiB.
	MaxBinaryBytes = 128 << 20
	// MaxRequestBytes and MaxStatusBytes bound what is read back from the directory.
	MaxRequestBytes = 4 << 10
	MaxStatusBytes  = 64 << 10
	// PickupWithin is how long a request may wait for the updater before it is called lost.
	PickupWithin = 10 * time.Minute
	// FinishWithin is how long a running update is believed: the updater's unit gives up after 20 minutes.
	FinishWithin = 30 * time.Minute
)

// Phases of an update, as Status.Phase says.
const (
	PhaseVerifying   = "verifying"
	PhaseInstalling  = "installing"
	PhaseStarting    = "starting"
	PhaseRollingBack = "rolling-back"
	PhaseDone        = "done"
)

// Request is request.json: what the agent asks the updater to install.
type Request struct {
	Version     string    `json:"version"`
	SHA256      string    `json:"sha256"`
	RequestedAt time.Time `json:"requested_at"`
}

// Status is status.json: apitypes.AgentUpdate without Available, which only the agent knows.
type Status struct {
	State      apitypes.AgentUpdateState `json:"state"`
	Phase      string                    `json:"phase,omitempty"`
	From       string                    `json:"from,omitempty"`
	To         string                    `json:"to,omitempty"`
	Message    string                    `json:"message,omitempty"`
	StartedAt  *time.Time                `json:"started_at,omitempty"`
	FinishedAt *time.Time                `json:"finished_at,omitempty"`
}

// Version is a release number, vMAJOR.MINOR.PATCH.
type Version [3]int

var versionRE = regexp.MustCompile(`^v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$`)

// ParseVersion reads a plain release number; anything else (a pre-release, a build suffix, "dev") is not one.
func ParseVersion(s string) (Version, bool) {
	m := versionRE.FindStringSubmatch(s)
	if m == nil {
		return Version{}, false
	}
	var v Version
	for i := range v {
		v[i], _ = strconv.Atoi(m[i+1])
	}
	return v, true
}

// Less says v comes before w.
func (v Version) Less(w Version) bool {
	for i := range v {
		if v[i] != w[i] {
			return v[i] < w[i]
		}
	}
	return false
}

// CheckForward refuses a version that is not a plain release number or is not newer than the running one. A running
// version that is not a release number (a development build) accepts any release.
func CheckForward(candidate, running string) error {
	c, ok := ParseVersion(candidate)
	if !ok {
		return fmt.Errorf("version %q is not a release number (vMAJOR.MINOR.PATCH)", candidate)
	}
	if r, ok := ParseVersion(running); ok && !r.Less(c) {
		if r == c {
			return fmt.Errorf("%s is the version that runs already", candidate)
		}
		return fmt.Errorf("%s is older than the %s that runs: updating only goes forward", candidate, running)
	}
	return nil
}

// ValidSHA256 says s is a hex SHA-256 digest (lower case).
func ValidSHA256(s string) bool {
	if len(s) != 64 || s != strings.ToLower(s) {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}

// machines are the ELF machine of each architecture a release is built for.
var machines = map[string]elf.Machine{
	"amd64": elf.EM_X86_64, "arm64": elf.EM_AARCH64, "386": elf.EM_386, "arm": elf.EM_ARM, "riscv64": elf.EM_RISCV,
}

// CheckELF says the file is a Linux executable for the architecture goarch (runtime.GOARCH of the running agent).
func CheckELF(r io.ReaderAt, goarch string) error {
	f, err := elf.NewFile(r)
	if err != nil {
		return errors.New("the file is not a Linux executable (ELF)")
	}
	want, known := machines[goarch]
	switch {
	case f.OSABI != elf.ELFOSABI_NONE && f.OSABI != elf.ELFOSABI_LINUX:
		return errors.New("the file is not a Linux executable")
	case f.Type != elf.ET_EXEC && f.Type != elf.ET_DYN:
		return errors.New("the file is not an executable")
	case !known:
		return fmt.Errorf("this machine's architecture (%s) is not one the agent is released for", goarch)
	case f.Machine != want:
		return fmt.Errorf("the binary is for %s, this machine is %s", f.Machine, goarch)
	}
	return nil
}

// WriteJSON replaces dir/name with v, atomically: a reader sees the old file or the new one, never half of one. The new
// file is created exclusively, so a link planted under the temporary name is not followed.
func WriteJSON(dir, name string, mode os.FileMode, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "."+name+".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(append(b, '\n')); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), filepath.Join(dir, name))
}

// ReadStatus says where the update stands, from the update directory dir, at time now. A missing, oversized or malformed
// status is idle. An update that is believed running but cannot be (its request waited too long for the updater, or the
// updater stopped without writing its end) is reported failed, so that the dashboard is not told "running" for ever.
func ReadStatus(dir string, now time.Time) Status {
	st := readStatus(dir)
	if req, ok := readRequest(dir); ok {
		// The request is deleted as soon as the updater takes it: while it is there, the updater has not started.
		if now.Sub(req.RequestedAt) > PickupWithin {
			return Status{State: apitypes.AgentUpdateFailed, Phase: PhaseVerifying, To: req.Version, StartedAt: &req.RequestedAt,
				Message: "The host's updater did not pick the request up. Check `systemctl status keelson-agent-update.path` on the server, or run `sudo keelson-agent install --upgrade` there."}
		}
		return Status{State: apitypes.AgentUpdateRunning, Phase: PhaseVerifying, To: req.Version, StartedAt: &req.RequestedAt}
	}
	if st.State == apitypes.AgentUpdateRunning && (st.StartedAt == nil || now.Sub(*st.StartedAt) > FinishWithin) {
		st.State = apitypes.AgentUpdateFailed
		st.Message = "The update did not report an end. See " + LogName + " in the agent's update directory, and `journalctl -u keelson-agent-update` on the server."
	}
	return st
}

func readStatus(dir string) Status {
	b, err := readCapped(filepath.Join(dir, StatusName), MaxStatusBytes)
	if err != nil {
		return Status{State: apitypes.AgentUpdateIdle}
	}
	var st Status
	if json.Unmarshal(b, &st) != nil {
		return Status{State: apitypes.AgentUpdateIdle}
	}
	switch st.State {
	case apitypes.AgentUpdateRunning, apitypes.AgentUpdateDone, apitypes.AgentUpdateFailed, apitypes.AgentUpdateRolledBack:
		return st
	}
	return Status{State: apitypes.AgentUpdateIdle}
}

// Pending says a request waits for the updater (it is deleted when the updater takes it).
func Pending(dir string) bool {
	_, ok := readRequest(dir)
	return ok
}

func readRequest(dir string) (Request, bool) {
	b, err := readCapped(filepath.Join(dir, RequestName), MaxRequestBytes)
	if err != nil {
		return Request{}, false
	}
	var req Request
	if json.Unmarshal(b, &req) != nil {
		return Request{}, false
	}
	return req, true
}

// readCapped reads a regular file of at most max bytes.
func readCapped(path string, max int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > max {
		return nil, errors.New("too large")
	}
	return b, nil
}
