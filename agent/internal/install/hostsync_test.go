package install

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/credentials"
)

const rotationID = "0123456789abcdef0123456789abcdef"

var rotated = credentials.Set{Token: strings.Repeat("d", 64), DeploySecret: strings.Repeat("e", 64), RelayCredential: strings.Repeat("f", 64)}

// rotate records a confirmed rotation, as the running agent does.
func rotate(t *testing.T, p Paths, base credentials.Set) {
	t.Helper()
	m, err := credentials.Open(p.DataDir(), base, nil)
	if err != nil {
		t.Fatal(err)
	}
	set := rotated
	if base.RelayCredential == "" {
		set.RelayCredential = ""
	}
	if _, err := m.Prepare(credentials.Rotation{ID: rotationID, Set: set}); err != nil {
		t.Fatal(err)
	}
	m.RelayAccepted(set.RelayCredential)
	if _, err := m.Confirm(rotationID, credentials.Proof{NewSecret: true}); err != nil {
		t.Fatal(err)
	}
}

func TestSyncHostWritesTheRotatedCredentialsIntoTheFiles(t *testing.T) {
	r := newRig(t)
	b := r.install()
	p := Paths{r.root}
	sync := func() {
		t.Helper()
		if err := SyncHost(SyncOptions{Root: r.root, Sys: r.sys}); err != nil {
			t.Fatal(err)
		}
	}
	sync() // nothing rotated: nothing changes
	if got := strings.TrimSpace(r.read("etc/keelson/token")); got != b.Token {
		t.Fatalf("token %q", got)
	}

	rotate(t, p, credentials.Set{Token: b.Token, DeploySecret: b.DeploySecret})
	sync()
	sync()
	for path, want := range map[string]string{p.Token(): rotated.Token, p.DeploySecret(): rotated.DeploySecret} {
		if got := strings.TrimSpace(r.read(strings.TrimPrefix(path, r.root+"/"))); got != want {
			t.Errorf("%s: %q", path, got)
		}
		if mode(t, path) != 0o640 || r.sys.owners[path] != "root:keelson" {
			t.Errorf("%s: %v %s", path, mode(t, path), r.sys.owners[path])
		}
	}
	// A later install hands out what the agent accepts.
	if again := r.install(); again.Token != rotated.Token || again.DeploySecret != rotated.DeploySecret {
		t.Error("the bundle of a later install has the old credentials")
	}
}

func TestSyncHostKeepsTheRestOfRelayJSON(t *testing.T) {
	c, g := connectRig(t)
	if _, err := c.connect(g); err != nil {
		t.Fatal(err)
	}
	p := Paths{c.root}
	before := map[string]any{}
	if err := json.Unmarshal([]byte(c.read("etc/keelson/relay.json")), &before); err != nil {
		t.Fatal(err)
	}
	rotate(t, p, credentials.Set{Token: testToken, DeploySecret: testSecret, RelayCredential: before["credential"].(string)})
	if err := SyncHost(SyncOptions{Root: c.root, Sys: c.sys}); err != nil {
		t.Fatal(err)
	}
	after := map[string]any{}
	if err := json.Unmarshal([]byte(c.read("etc/keelson/relay.json")), &after); err != nil {
		t.Fatal(err)
	}
	before["credential"] = rotated.RelayCredential
	for k, v := range before {
		if after[k] != v {
			t.Errorf("%s: %v, want %v", k, after[k], v)
		}
	}
	if len(after) != len(before) {
		t.Errorf("%v", after)
	}
}

func TestSyncHostRenewsTheServerCertificateOnlyNearItsEnd(t *testing.T) {
	r := newRig(t)
	installedAt := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	r.opts.Now = func() time.Time { return installedAt }
	r.install()
	cert := func() string { return r.read("etc/keelson/tls/server.crt") }
	key := r.read("etc/keelson/tls/server.key")
	first := cert()
	old, err := parseCert([]byte(first))
	if err != nil {
		t.Fatal(err)
	}
	at := func(now time.Time) {
		t.Helper()
		if err := SyncHost(SyncOptions{Root: r.root, Sys: r.sys, Now: func() time.Time { return now }}); err != nil {
			t.Fatal(err)
		}
	}
	at(old.NotAfter.Add(-renewBefore - time.Hour))
	if cert() != first {
		t.Fatal("renewed too early")
	}
	at(old.NotAfter.Add(-renewBefore + time.Hour))
	renewed, err := parseCert([]byte(cert()))
	if err != nil {
		t.Fatal(err)
	}
	if !renewed.NotAfter.After(old.NotAfter) {
		t.Fatalf("not renewed: %s", renewed.NotAfter)
	}
	for _, host := range []string{"203.0.113.10", "127.0.0.1", "localhost"} {
		if err := renewed.VerifyHostname(host); err != nil {
			t.Errorf("lost a name: %v", err)
		}
	}
	ca, err := parseCert([]byte(r.read("etc/keelson/tls/ca.crt")))
	if err != nil {
		t.Fatal(err)
	}
	if err := renewed.CheckSignatureFrom(ca); err != nil {
		t.Error(err)
	}
	// The same key: one file changes, so the running agent never sees a certificate without its key.
	if r.read("etc/keelson/tls/server.key") != key {
		t.Error("the key changed")
	}

	// At the authority's end there is nothing further to get: the certificate is left alone.
	at(ca.NotAfter.Add(-time.Hour))
	capped := cert()
	at(ca.NotAfter.Add(-time.Minute))
	if cert() != capped {
		t.Error("reissued although it cannot end later")
	}
}
