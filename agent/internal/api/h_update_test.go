package api

import (
	"bytes"
	"crypto/sha256"
	"debug/elf"
	"encoding/binary"
	"encoding/hex"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/selfupdate"
)

// agentBinary is the header of an ELF64 executable for the machine the tests run on, followed by a payload that makes
// each build of it differ.
func agentBinary(machine elf.Machine, payload string) []byte {
	var b bytes.Buffer
	b.Write([]byte{0x7f, 'E', 'L', 'F', byte(elf.ELFCLASS64), byte(elf.ELFDATA2LSB), 1, 0, 0, 0, 0, 0, 0, 0, 0, 0})
	binary.Write(&b, binary.LittleEndian, struct {
		Type, Machine              uint16
		Version                    uint32
		Entry, Phoff, Shoff        uint64
		Flags                      uint32
		Ehsize, Phentsize, Phnum   uint16
		Shentsize, Shnum, Shstrndx uint16
	}{Type: uint16(elf.ET_EXEC), Machine: uint16(machine), Version: 1, Ehsize: 64, Phentsize: 56, Shentsize: 64})
	b.WriteString(payload)
	return b.Bytes()
}

func thisMachine(t *testing.T) elf.Machine {
	t.Helper()
	switch runtime.GOARCH {
	case "amd64":
		return elf.EM_X86_64
	case "arm64":
		return elf.EM_AARCH64
	}
	t.Skipf("no release is built for %s", runtime.GOARCH)
	return 0
}

func otherMachine(t *testing.T) elf.Machine {
	if thisMachine(t) == elf.EM_X86_64 {
		return elf.EM_AARCH64
	}
	return elf.EM_X86_64
}

// updatable is a rig whose agent runs v0.6.0 and has its host updater installed.
func updatable(t *testing.T, opts ...rigOption) (*rig, string) {
	t.Helper()
	unit := filepath.Join(t.TempDir(), selfupdate.PathUnit)
	if err := os.WriteFile(unit, []byte("[Path]\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	all := append([]rigOption{func(r *rig) {
		r.deps.Version = "v0.6.0"
		r.deps.UpdateUnit = unit
		if err := os.MkdirAll(filepath.Join(r.deps.DataDir, selfupdate.Dir), 0o750); err != nil {
			t.Fatal(err)
		}
	}}, opts...)
	r := newRig(t, all...)
	return r, filepath.Join(r.deps.DataDir, selfupdate.Dir)
}

// putUpdate sends the binary the way the dashboard does: signed over the query and an empty body, which is streamed.
func (r *rig) putUpdate(version, sum string, body []byte) resp {
	r.t.Helper()
	q := url.Values{"version": {version}, "sha256": {sum}}
	path := "/v2/server/update?" + q.Encode()
	now := time.Now()
	nonce := "update-nonce-" + strconv.FormatInt(r.stamps.Add(1), 10)
	u, _ := url.Parse(path)
	return r.send("PUT", path, body, map[string]string{
		HeaderTimestamp: strconv.FormatInt(now.Unix(), 10), HeaderNonce: nonce, HeaderActor: "tester",
		HeaderSignature: Sign(testSecret, now.Unix(), nonce, "PUT", u.RequestURI(), nil),
	})
}

func digest(b []byte) string { s := sha256.Sum256(b); return hex.EncodeToString(s[:]) }

func (r *rig) updateState() apitypes.AgentUpdate {
	r.t.Helper()
	var u apitypes.AgentUpdate
	if a := r.get("/v2/server/update"); a.status != http.StatusOK {
		r.t.Fatalf("%d %s", a.status, a.body)
	} else {
		a.decode(r.t, &u)
	}
	return u
}

func TestUpdateIsIdleAndAvailableOnceTheHostUpdaterIsInstalled(t *testing.T) {
	r, _ := updatable(t)
	if u := r.updateState(); !u.Available || u.State != apitypes.AgentUpdateIdle {
		t.Errorf("%+v", u)
	}
	// Without the updater's unit the agent says so and does not pretend.
	bare := newRig(t)
	if u := bare.updateState(); u.Available || u.State != apitypes.AgentUpdateIdle {
		t.Errorf("%+v", u)
	}
}

func TestUpdateStagesTheBinaryAndAsksTheHostToInstallIt(t *testing.T) {
	r, dir := updatable(t)
	bin := agentBinary(thisMachine(t), "v0.7.0")
	a := r.putUpdate("v0.7.0", digest(bin), bin)
	if a.status != http.StatusOK {
		t.Fatalf("%d %s", a.status, a.body)
	}
	var got apitypes.AgentUpdate
	a.decode(t, &got)
	if !got.Available || got.State != apitypes.AgentUpdateRunning || got.Phase != selfupdate.PhaseVerifying || got.From != "v0.6.0" || got.To != "v0.7.0" || got.StartedAt == nil {
		t.Errorf("answer: %+v", got)
	}
	staged, err := os.ReadFile(filepath.Join(dir, selfupdate.StagedName))
	if err != nil || !bytes.Equal(staged, bin) {
		t.Errorf("staged binary: %v", err)
	}
	reqBytes, err := os.ReadFile(filepath.Join(dir, selfupdate.RequestName))
	if err != nil || !strings.Contains(string(reqBytes), `"version":"v0.7.0"`) || !strings.Contains(string(reqBytes), digest(bin)) {
		t.Errorf("request: %v %s", err, reqBytes)
	}
	if info, _ := os.Stat(filepath.Join(dir, selfupdate.RequestName)); info.Mode().Perm() != 0o644 {
		t.Errorf("the request must be readable by root and the agent: %v", info.Mode())
	}
	if _, err := os.Stat(filepath.Join(dir, selfupdate.StagedName+".part")); err == nil {
		t.Error("the partial file must not stay")
	}
	// Until the updater takes the request the state is running; a second request is refused.
	if u := r.updateState(); u.State != apitypes.AgentUpdateRunning || u.To != "v0.7.0" {
		t.Errorf("state: %+v", u)
	}
	other := agentBinary(thisMachine(t), "v0.8.0")
	if a := r.putUpdate("v0.8.0", digest(other), other); a.status != http.StatusConflict || a.errorBody(t).Code != apitypes.CodeConflict {
		t.Errorf("an update already running: %d %s", a.status, a.body)
	}
	// What the updater wrote after it finished is what is reported, and then a new update may be asked.
	os.Remove(filepath.Join(dir, selfupdate.RequestName))
	if err := selfupdate.WriteJSON(dir, selfupdate.StatusName, 0o644, selfupdate.Status{State: apitypes.AgentUpdateDone, Phase: selfupdate.PhaseDone, From: "v0.6.0", To: "v0.7.0"}); err != nil {
		t.Fatal(err)
	}
	if u := r.updateState(); u.State != apitypes.AgentUpdateDone || u.To != "v0.7.0" {
		t.Errorf("state: %+v", u)
	}
}

func TestUpdateRefusesWhatItCannotInstallAndStagesNothing(t *testing.T) {
	good := agentBinary(thisMachine(t), "ok")
	for _, c := range []struct {
		name    string
		version string
		sum     string
		body    []byte
		status  int
		code    apitypes.ErrorCode
		message string
	}{
		{"a digest that is not the body's", "v0.7.0", digest([]byte("other")), good, 400, apitypes.CodeInvalid, "does not match"},
		{"a digest that is not a digest", "v0.7.0", "xyz", good, 400, apitypes.CodeInvalid, "sha256"},
		{"a digest in capitals", "v0.7.0", strings.ToUpper(digest(good)), good, 400, apitypes.CodeInvalid, "sha256"},
		{"the version that runs", "v0.6.0", digest(good), good, 400, apitypes.CodeInvalid, "runs already"},
		{"an older version", "v0.5.9", digest(good), good, 400, apitypes.CodeInvalid, "older"},
		{"a version that is not a release number", "latest", digest(good), good, 400, apitypes.CodeInvalid, "release number"},
		{"a pre-release", "v0.7.0-rc1", digest(good), good, 400, apitypes.CodeInvalid, "release number"},
		{"no version", "", digest(good), good, 400, apitypes.CodeInvalid, "release number"},
		{"a script", "v0.7.0", digest([]byte("#!/bin/sh\n")), []byte("#!/bin/sh\n"), 400, apitypes.CodeInvalid, "Linux executable"},
		{"a binary for another architecture", "v0.7.0", digest(agentBinary(otherMachine(t), "x")), agentBinary(otherMachine(t), "x"), 400, apitypes.CodeInvalid, "this machine is " + runtime.GOARCH},
		{"an empty body", "v0.7.0", digest(nil), nil, 400, apitypes.CodeInvalid, "Linux executable"},
	} {
		t.Run(c.name, func(t *testing.T) {
			r, dir := updatable(t)
			a := r.putUpdate(c.version, c.sum, c.body)
			if a.status != c.status || a.errorBody(t).Code != c.code || !strings.Contains(a.errorBody(t).Error, c.message) {
				t.Fatalf("%d %s, want %d with %q", a.status, a.body, c.status, c.message)
			}
			entries, _ := os.ReadDir(dir)
			if len(entries) != 0 {
				t.Errorf("a refused update leaves nothing in the update directory: %v", entries)
			}
			if u := r.updateState(); u.State != apitypes.AgentUpdateIdle {
				t.Errorf("state: %+v", u)
			}
		})
	}
}

func TestUpdateWithoutTheHostUpdaterIsAConflictThatSaysWhatToDo(t *testing.T) {
	good := agentBinary(thisMachine(t), "ok")
	r := newRig(t, func(r *rig) { r.deps.Version = "v0.6.0" })
	a := r.putUpdate("v0.7.0", digest(good), good)
	if a.status != http.StatusConflict || a.errorBody(t).Code != apitypes.CodeConflict || !strings.Contains(a.errorBody(t).Error, "install --upgrade") {
		t.Errorf("%d %s", a.status, a.body)
	}
	// The unit exists but the agent cannot write where the request goes: it is not available either.
	unit := filepath.Join(t.TempDir(), selfupdate.PathUnit)
	os.WriteFile(unit, nil, 0o644)
	r = newRig(t, func(r *rig) { r.deps.Version = "v0.6.0"; r.deps.UpdateUnit = unit })
	if u := r.updateState(); u.Available {
		t.Errorf("no update directory: %+v", u)
	}
	if a := r.putUpdate("v0.7.0", digest(good), good); a.status != http.StatusConflict {
		t.Errorf("%d %s", a.status, a.body)
	}
}

func TestUpdateBodyOverTheCapIsRefusedAndRemoved(t *testing.T) {
	if testing.Short() {
		t.Skip("sends the largest accepted body")
	}
	r, dir := updatable(t)
	big := make([]byte, selfupdate.MaxBinaryBytes+1)
	copy(big, agentBinary(thisMachine(t), ""))
	a := r.putUpdate("v0.7.0", digest(big), big)
	if a.status != http.StatusRequestEntityTooLarge {
		t.Fatalf("%d %s", a.status, a.body)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Errorf("left behind: %v", entries)
	}
}

func TestUpdateIsSignedLikeEveryWrite(t *testing.T) {
	r, dir := updatable(t)
	bin := agentBinary(thisMachine(t), "v0.7.0")
	q := "/v2/server/update?version=v0.7.0&sha256=" + digest(bin)
	// No signature, then a signature over another version: the query is what the signature covers.
	if a := r.send("PUT", q, bin, nil); a.status != http.StatusUnauthorized {
		t.Errorf("unsigned: %d", a.status)
	}
	now := time.Now()
	forged := Sign(testSecret, now.Unix(), "forged-nonce-1", "PUT", "/v2/server/update?version=v0.9.0&sha256="+digest(bin), nil)
	a := r.send("PUT", q, bin, map[string]string{HeaderTimestamp: strconv.FormatInt(now.Unix(), 10), HeaderNonce: "forged-nonce-1", HeaderSignature: forged})
	if a.status != http.StatusUnauthorized {
		t.Errorf("signature over another query: %d", a.status)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Errorf("nothing may be staged for a request that is not signed: %v", entries)
	}
	// A signed request is replayed to no effect.
	good := r.putUpdate("v0.7.0", digest(bin), bin)
	if good.status != http.StatusOK {
		t.Fatalf("%d %s", good.status, good.body)
	}
}

func TestUpdateIsRecordedInTheAuditLogWithoutTheBinary(t *testing.T) {
	r, _ := updatable(t)
	bin := agentBinary(thisMachine(t), "v0.7.0")
	if a := r.putUpdate("v0.7.0", digest(bin), bin); a.status != http.StatusOK {
		t.Fatalf("%d %s", a.status, a.body)
	}
	a := r.get("/v2/audit")
	if !strings.Contains(string(a.body), `"agent.update"`) || !strings.Contains(string(a.body), "v0.7.0") {
		t.Errorf("audit: %s", a.body)
	}
}

// The copy of a dashboard travels like the binary: streamed, with its digest in the signed query.
func TestTheCopyOfADashboardIsStreamedUnderASignedQuery(t *testing.T) {
	r := newRig(t)
	send := func(signed, sent string) resp {
		now, nonce := time.Now(), "copy-nonce-"+strconv.FormatInt(r.stamps.Add(1), 10)
		return r.send("PUT", "/v2/server/dashboard-backup?"+sent, []byte("copy"), map[string]string{
			HeaderTimestamp: strconv.FormatInt(now.Unix(), 10), HeaderNonce: nonce, HeaderActor: "tester",
			HeaderSignature: Sign(testSecret, now.Unix(), nonce, "PUT", "/v2/server/dashboard-backup?"+signed, nil),
		})
	}
	q := "keep=7&name=dash&sha256=" + digest([]byte("copy"))
	var out apitypes.DashboardBackup
	send(q, q).decode(t, &out)
	if out.Key != "_dashboard/dash:7:copy" {
		t.Errorf("handed over: %+v", out)
	}
	if a := send(q, strings.Replace(q, "keep=7", "keep=1", 1)); a.status != http.StatusUnauthorized {
		t.Errorf("another query than the one signed: %d", a.status)
	}
}
