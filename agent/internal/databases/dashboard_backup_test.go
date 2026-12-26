package databases

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/notify"
)

func dashboardParams(name, body string) apitypes.DashboardBackupParams {
	sum := sha256.Sum256([]byte(body))
	return apitypes.DashboardBackupParams{Name: name, SHA256: hex.EncodeToString(sum[:]), Keep: 2}
}

func TestACopyOfTheDashboardIsKeptEncryptedAndOldOnesGo(t *testing.T) {
	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	dest := t.TempDir()
	m := newMachine(t, serverYAML("alpha", id.Recipient().String(), dest), nil)
	store := func(name, body string) apitypes.DashboardBackup {
		t.Helper()
		out, err := m.svc.StoreDashboardBackup(context.Background(), dashboardParams(name, body), strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		m.clock = m.clock.Add(24 * time.Hour)
		return out
	}
	// The copies of another dashboard, whose name starts the same, and of the server itself are not this one's to delete.
	other := store("dash-2", "other")
	server := m.backup()
	first := store("dash", "one")
	second, third := store("dash", "two"), store("dash", "three")
	if first.OffServer || !slices.Equal(first.Destinations, []string{"local:" + dest}) {
		t.Fatalf("where it went: %+v", first)
	}
	for key, want := range map[string]bool{other.Key: true, server.Key: true, first.Key: false, second.Key: true, third.Key: true} {
		if _, err := os.Stat(filepath.Join(dest, key)); (err == nil) != want {
			t.Errorf("%s: kept %v, want %v", key, err == nil, want)
		}
	}
	plain := filepath.Join(t.TempDir(), "copy")
	if err := decryptFile(filepath.Join(dest, third.Key), plain, id); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(plain); string(b) != "three" {
		t.Fatalf("the copy holds %q", b)
	}
	if left, _ := filepath.Glob(filepath.Join(m.svc.dir, stagingDir, "*")); len(left) > 0 {
		t.Errorf("staged files are left: %v", left)
	}
}

func TestACopyOfTheDashboardThatCannotBeKeptIsRefusedAndTold(t *testing.T) {
	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	store := func(m *machine, p apitypes.DashboardBackupParams) error {
		_, err := m.svc.StoreDashboardBackup(context.Background(), p, strings.NewReader("x"))
		return err
	}
	keyless := newMachine(t, "schema: 2\nkind: server\nserver: alpha\n", nil)
	m := newMachine(t, serverYAML("alpha", id.Recipient().String(), t.TempDir()), nil)
	good := dashboardParams("dash", "x")
	for name, c := range map[string]struct {
		m    *machine
		edit func(*apitypes.DashboardBackupParams)
	}{
		"no key":        {keyless, func(*apitypes.DashboardBackupParams) {}},
		"other content": {m, func(p *apitypes.DashboardBackupParams) { p.SHA256 = strings.Repeat("0", 64) }},
		"a path":        {m, func(p *apitypes.DashboardBackupParams) { p.Name = "../x" }},
		"keeps none":    {m, func(p *apitypes.DashboardBackupParams) { p.Keep = 0 }},
	} {
		p := good
		c.edit(&p)
		var bad *RequestError
		if err := store(c.m, p); !errors.As(err, &bad) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if len(m.events)+len(keyless.events) != 0 {
		t.Fatalf("a refused request is not an alert: %v", m.events)
	}

	// The destination is a file: nothing can be stored there. Told once a day, then when it works again.
	blocked := filepath.Join(t.TempDir(), "taken")
	if err := os.WriteFile(blocked, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	b := newMachine(t, serverYAML("alpha", id.Recipient().String(), blocked), nil)
	for range 3 {
		if err := store(b, good); !errors.Is(err, ErrDestination) {
			t.Fatalf("got %v", err)
		}
		b.clock = b.clock.Add(time.Hour)
	}
	if err := os.Remove(blocked); err != nil {
		t.Fatal(err)
	}
	if err := store(b, good); err != nil {
		t.Fatal(err)
	}
	if len(b.events) != 2 || b.events[0].Type != notify.EventJobFailed || b.events[1].Type != notify.EventJobRecovered {
		t.Fatalf("told: %+v", b.events)
	}
}
