package selfupdate

import (
	"bytes"
	"debug/elf"
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

// elfHeader is the header of an ELF64 little-endian executable of the machine: all the checks read.
func elfHeader(machine elf.Machine, typ elf.Type) []byte {
	var b bytes.Buffer
	b.Write([]byte{0x7f, 'E', 'L', 'F', byte(elf.ELFCLASS64), byte(elf.ELFDATA2LSB), 1, 0, 0, 0, 0, 0, 0, 0, 0, 0})
	binary.Write(&b, binary.LittleEndian, struct {
		Type      uint16
		Machine   uint16
		Version   uint32
		Entry     uint64
		Phoff     uint64
		Shoff     uint64
		Flags     uint32
		Ehsize    uint16
		Phentsize uint16
		Phnum     uint16
		Shentsize uint16
		Shnum     uint16
		Shstrndx  uint16
	}{Type: uint16(typ), Machine: uint16(machine), Version: 1, Ehsize: 64, Phentsize: 56, Shentsize: 64})
	return b.Bytes()
}

func TestCheckForwardOnlyAcceptsNewerReleaseNumbers(t *testing.T) {
	for _, c := range []struct {
		candidate, running string
		ok                 bool
	}{
		{"v0.7.0", "v0.6.9", true},
		{"v1.0.0", "v0.99.99", true},
		{"v0.10.0", "v0.9.0", true}, // numbers, not text: 10 is after 9
		{"v0.7.0", "dev", true},
		{"v0.7.0", "v0.7.0-3-g1a2b3c4-dirty", true}, // a build between releases is not a release number: anything goes forward
		{"v0.7.0", "v0.7.0", false},
		{"v0.6.0", "v0.7.0", false},
		{"v0.9.0", "v0.10.0", false},
		{"0.7.0", "v0.6.0", false},
		{"v0.7", "v0.6.0", false},
		{"v0.7.0-rc1", "v0.6.0", false},
		{"v0.7.0+build", "v0.6.0", false},
		{"v01.7.0", "v0.6.0", false},
		{"", "v0.6.0", false},
		{"v0.7.0\n", "v0.6.0", false},
	} {
		if err := CheckForward(c.candidate, c.running); (err == nil) != c.ok {
			t.Errorf("CheckForward(%q, %q) = %v, want ok=%v", c.candidate, c.running, err, c.ok)
		}
	}
}

func TestValidSHA256(t *testing.T) {
	good := strings.Repeat("ab", 32)
	for s, want := range map[string]bool{good: true, strings.ToUpper(good): false, good[:62]: false, good + "00": false, strings.Repeat("zz", 32): false, "": false} {
		if got := ValidSHA256(s); got != want {
			t.Errorf("ValidSHA256(%q) = %v", s, got)
		}
	}
}

func TestCheckELFWantsALinuxExecutableForThisArchitecture(t *testing.T) {
	for _, c := range []struct {
		name   string
		data   []byte
		goarch string
		want   string // empty: accepted
	}{
		{"amd64 on amd64", elfHeader(elf.EM_X86_64, elf.ET_EXEC), "amd64", ""},
		{"a position-independent arm64 on arm64", elfHeader(elf.EM_AARCH64, elf.ET_DYN), "arm64", ""},
		{"arm64 on amd64", elfHeader(elf.EM_AARCH64, elf.ET_EXEC), "amd64", "AARCH64"},
		{"amd64 on arm64", elfHeader(elf.EM_X86_64, elf.ET_EXEC), "arm64", "X86_64"},
		{"an object file", elfHeader(elf.EM_X86_64, elf.ET_REL), "amd64", "not an executable"},
		{"a script", []byte("#!/bin/sh\necho hi\n"), "amd64", "not a Linux executable"},
		{"a macOS binary", []byte{0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1}, "amd64", "not a Linux executable"},
		{"empty", nil, "amd64", "not a Linux executable"},
		{"an architecture there is no release for", elfHeader(elf.EM_X86_64, elf.ET_EXEC), "mips", "not one the agent is released for"},
	} {
		err := CheckELF(bytes.NewReader(c.data), c.goarch)
		switch {
		case c.want == "" && err != nil:
			t.Errorf("%s: %v", c.name, err)
		case c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)):
			t.Errorf("%s: got %v, want %q", c.name, err, c.want)
		}
	}
}

func writeStatus(t *testing.T, dir string, v any) {
	t.Helper()
	if err := WriteJSON(dir, StatusName, 0o644, v); err != nil {
		t.Fatal(err)
	}
}

func TestReadStatusReportsWhatTheUpdaterWroteAndNeverGetsStuck(t *testing.T) {
	now := time.Date(2030, 1, 1, 12, 0, 0, 0, time.UTC)
	ago := func(d time.Duration) *time.Time { t := now.Add(-d); return &t }

	t.Run("nothing asked", func(t *testing.T) {
		if st := ReadStatus(t.TempDir(), now); st.State != apitypes.AgentUpdateIdle {
			t.Errorf("%+v", st)
		}
	})
	t.Run("a status that is garbage, oversized or of an unknown state is idle", func(t *testing.T) {
		for name, content := range map[string]string{"garbage": "{nope", "oversized": `{"state":"done","message":"` + strings.Repeat("x", MaxStatusBytes) + `"}`, "unknown": `{"state":"exploded"}`} {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, StatusName), []byte(content), 0o644); err != nil {
				t.Fatal(err)
			}
			if st := ReadStatus(dir, now); st.State != apitypes.AgentUpdateIdle || st.Message != "" {
				t.Errorf("%s: %+v", name, st)
			}
		}
	})
	t.Run("a finished update is reported as written", func(t *testing.T) {
		dir := t.TempDir()
		writeStatus(t, dir, Status{State: apitypes.AgentUpdateRolledBack, Phase: PhaseRollingBack, From: "v0.6.0", To: "v0.7.0", Message: "back", StartedAt: ago(time.Hour), FinishedAt: ago(59 * time.Minute)})
		if st := ReadStatus(dir, now); st.State != apitypes.AgentUpdateRolledBack || st.From != "v0.6.0" || st.Message != "back" || st.FinishedAt == nil {
			t.Errorf("%+v", st)
		}
	})
	t.Run("a running update that never ended is failed after a while", func(t *testing.T) {
		dir := t.TempDir()
		writeStatus(t, dir, Status{State: apitypes.AgentUpdateRunning, Phase: PhaseInstalling, StartedAt: ago(FinishWithin + time.Minute)})
		if st := ReadStatus(dir, now); st.State != apitypes.AgentUpdateFailed || st.Message == "" {
			t.Errorf("%+v", st)
		}
		writeStatus(t, dir, Status{State: apitypes.AgentUpdateRunning, Phase: PhaseInstalling, StartedAt: ago(time.Minute)})
		if st := ReadStatus(dir, now); st.State != apitypes.AgentUpdateRunning || st.Phase != PhaseInstalling {
			t.Errorf("a recent one is running: %+v", st)
		}
	})
	t.Run("a request the updater did not take is running, then lost", func(t *testing.T) {
		dir := t.TempDir()
		writeStatus(t, dir, Status{State: apitypes.AgentUpdateDone, From: "v0.5.0", To: "v0.6.0"})
		if err := WriteJSON(dir, RequestName, 0o644, Request{Version: "v0.7.0", SHA256: strings.Repeat("a", 64), RequestedAt: now.Add(-time.Minute)}); err != nil {
			t.Fatal(err)
		}
		if st := ReadStatus(dir, now); st.State != apitypes.AgentUpdateRunning || st.Phase != PhaseVerifying || st.To != "v0.7.0" {
			t.Errorf("a waiting request hides the last finished update: %+v", st)
		}
		if st := ReadStatus(dir, now.Add(PickupWithin)); st.State != apitypes.AgentUpdateFailed || !strings.Contains(st.Message, "did not pick") {
			t.Errorf("a lost request: %+v", st)
		}
	})
}
