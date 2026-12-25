package credentials_test

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/credentials"
	"github.com/0x2u/keelson/agent/internal/install"
)

func secret(c string) string { return strings.Repeat(c, 64) }

var (
	installed = credentials.Set{Token: secret("a"), DeploySecret: secret("b"), RelayCredential: secret("c")}
	next      = credentials.Set{Token: secret("d"), DeploySecret: secret("e"), RelayCredential: secret("f")}
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func open(t *testing.T, dir string, base credentials.Set, c *clock) *credentials.Manager {
	t.Helper()
	m, err := credentials.Open(dir, base, c.now)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func rotation(id string, set credentials.Set) credentials.Rotation {
	return credentials.Rotation{ID: id, Set: set}
}

const id1, id2 = "0123456789abcdef0123456789abcdef", "fedcba9876543210fedcba9876543210"

func proven(m *credentials.Manager, set credentials.Set) credentials.Proof {
	m.RelayAccepted(set.RelayCredential)
	return credentials.Proof{NewSecret: true}
}

// Whatever step the agent is restarted after, one of the two sets works, and the confirmed one stays.
func TestARotationSurvivesARestartAtEveryStep(t *testing.T) {
	dir, c := t.TempDir(), &clock{time.Unix(1_700_000_000, 0)}
	m := open(t, dir, installed, c)
	if _, err := m.Prepare(rotation(id1, next)); err != nil {
		t.Fatal(err)
	}

	m = open(t, dir, installed, c)
	if !m.TokenOK(installed.Token) || !m.TokenOK(next.Token) {
		t.Fatal("after a restart between the two steps, both tokens must work")
	}
	if cur, pending := m.Secrets(); cur != installed.DeploySecret || pending != next.DeploySecret {
		t.Fatalf("secrets %q %q", cur, pending)
	}
	if got := m.RelayCandidates(); len(got) != 2 || got[0] != next.RelayCredential || got[1] != installed.RelayCredential {
		t.Fatalf("relay candidates %v", got)
	}

	if _, err := m.Confirm(id1, proven(m, next)); err != nil {
		t.Fatal(err)
	}
	// The start-up files were not rewritten (the agent cannot): the rotation still wins.
	m = open(t, dir, installed, c)
	if m.TokenOK(installed.Token) || !m.TokenOK(next.Token) || m.Current() != next {
		t.Fatalf("after confirmation only the new ones work: %+v", m.Current())
	}
	if got := m.RelayCandidates(); len(got) != 1 || got[0] != next.RelayCredential {
		t.Fatalf("relay candidates %v", got)
	}
	// Once root has rewritten the files, they and the rotation say the same.
	if got := open(t, dir, next, c).Current(); got != next {
		t.Fatalf("%+v", got)
	}
	// A confirmation whose answer was lost is sent again.
	if changed, err := m.Confirm(id1, credentials.Proof{}); changed || err != nil {
		t.Fatalf("a repeated confirmation: %v %v", changed, err)
	}
}

func TestAnUnconfirmedRotationExpiresAndLeavesTheOldCredentials(t *testing.T) {
	dir, c := t.TempDir(), &clock{time.Unix(1_700_000_000, 0)}
	m := open(t, dir, installed, c)
	if _, err := m.Prepare(rotation(id1, next)); err != nil {
		t.Fatal(err)
	}
	c.t = c.t.Add(credentials.PendingTTL)
	if m.TokenOK(next.Token) || !m.TokenOK(installed.Token) {
		t.Fatal("an expired rotation must not be honoured")
	}
	if _, pending := m.Secrets(); pending != "" || len(m.RelayCandidates()) != 1 || m.Status().Pending != nil {
		t.Fatal("an expired rotation must be gone")
	}
	if _, err := m.Confirm(id1, proven(m, next)); !errors.Is(err, credentials.ErrNoRotation) {
		t.Fatalf("confirming an expired rotation: %v", err)
	}
}

func TestAbortDropsOnlyTheNamedRotation(t *testing.T) {
	c := &clock{time.Unix(1_700_000_000, 0)}
	m := open(t, t.TempDir(), installed, c)
	if _, err := m.Prepare(rotation(id1, next)); err != nil {
		t.Fatal(err)
	}
	if err := m.Abort(id2); err != nil || !m.TokenOK(next.Token) {
		t.Fatalf("aborting another one: %v", err)
	}
	if err := m.Abort(id1); err != nil || m.TokenOK(next.Token) || !m.TokenOK(installed.Token) {
		t.Fatalf("aborting it: %v", err)
	}
	if err := m.Abort(id1); err != nil {
		t.Fatalf("aborting again: %v", err)
	}
}

// Somebody who writes new values into the files (a new installation, a new connection, by hand) takes over.
func TestNewStartUpCredentialsWinOverAnEarlierRotation(t *testing.T) {
	dir, c := t.TempDir(), &clock{time.Unix(1_700_000_000, 0)}
	m := open(t, dir, installed, c)
	if _, err := m.Prepare(rotation(id1, next)); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Confirm(id1, proven(m, next)); err != nil {
		t.Fatal(err)
	}
	fresh := credentials.Set{Token: secret("1"), DeploySecret: secret("2"), RelayCredential: secret("3")}
	if got := open(t, dir, fresh, c).Current(); got != fresh {
		t.Fatalf("%+v", got)
	}
}

// Many rotations without a restart must not let the values the files still hold come back.
func TestOldFilesDoNotComeBackAfterManyRotations(t *testing.T) {
	dir, c := t.TempDir(), &clock{time.Unix(1_700_000_000, 0)}
	m := open(t, dir, installed, c)
	var last credentials.Set
	for i := range 40 {
		suffix := strings.Repeat(string(rune('A'+i%26)), 30) + strings.Repeat(string(rune('a'+i/26)), 30)
		last = credentials.Set{Token: "tk" + suffix, DeploySecret: "ds" + suffix, RelayCredential: "rc" + suffix}
		id := strings.Repeat("0", 30) + string("0123456789"[i/10]) + string("0123456789"[i%10])
		if _, err := m.Prepare(rotation(id, last)); err != nil {
			t.Fatal(err)
		}
		if _, err := m.Confirm(id, proven(m, last)); err != nil {
			t.Fatal(err)
		}
	}
	if got := open(t, dir, installed, c).Current(); got != last {
		t.Fatalf("the installation's values came back: %+v", got)
	}
}

func TestPrepareRefusesWhatCouldNotBeARotation(t *testing.T) {
	c := &clock{time.Unix(1_700_000_000, 0)}
	m := open(t, t.TempDir(), installed, c)
	with := func(edit func(*credentials.Set)) credentials.Set {
		s := next
		edit(&s)
		return s
	}
	for name, r := range map[string]credentials.Rotation{
		"short id":            rotation("abc", next),
		"short token":         rotation(id1, with(func(s *credentials.Set) { s.Token = "short" })),
		"a line in a secret":  rotation(id1, with(func(s *credentials.Set) { s.DeploySecret = secret("e") + "\nx" })),
		"same as each other":  rotation(id1, with(func(s *credentials.Set) { s.DeploySecret = s.Token })),
		"the current token":   rotation(id1, with(func(s *credentials.Set) { s.Token = installed.Token })),
		"the current secret":  rotation(id1, with(func(s *credentials.Set) { s.DeploySecret = installed.DeploySecret })),
		"the token as secret": rotation(id1, with(func(s *credentials.Set) { s.DeploySecret = installed.Token })),
	} {
		if _, err := m.Prepare(r); !errors.Is(err, credentials.ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		} else if strings.Contains(err.Error(), secret("e")) {
			t.Errorf("%s: the error carries a value", name)
		}
	}
	direct := open(t, t.TempDir(), credentials.Set{Token: installed.Token, DeploySecret: installed.DeploySecret}, c)
	if _, err := direct.Prepare(rotation(id1, next)); !errors.Is(err, credentials.ErrInvalid) {
		t.Errorf("a relay credential for a direct server: %v", err)
	}
	if _, err := credentials.Static(installed).Prepare(rotation(id1, next)); !errors.Is(err, credentials.ErrStatic) {
		t.Errorf("static: %v", err)
	}

	if _, err := m.Prepare(rotation(id1, next)); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Prepare(rotation(id1, next)); err != nil {
		t.Errorf("the same rotation again: %v", err)
	}
	if _, err := m.Prepare(rotation(id1, with(func(s *credentials.Set) { s.Token = secret("9") }))); !errors.Is(err, credentials.ErrInvalid) {
		t.Errorf("another content under the same id: %v", err)
	}
}

func TestConfirmationWantsProof(t *testing.T) {
	c := &clock{time.Now()}
	m := open(t, t.TempDir(), installed, c)
	r := rotation(id1, next)
	r.Client, _ = clientCert(t, c.t)
	stored, err := m.Prepare(r)
	if err != nil {
		t.Fatal(err)
	}
	leaf := parse(t, stored.Client.CertPEM)
	other, _ := clientCert(t, c.t)
	refused := func(what string, p credentials.Proof) {
		t.Helper()
		if _, err := m.Confirm(id1, p); !errors.Is(err, credentials.ErrNotProven) {
			t.Errorf("%s: %v", what, err)
		}
	}
	refused("the old secret", credentials.Proof{Client: leaf})
	refused("no certificate", credentials.Proof{NewSecret: true})
	refused("another certificate", credentials.Proof{NewSecret: true, Client: parse(t, other.CertPEM)})
	refused("a relay credential nobody used", credentials.Proof{NewSecret: true, Client: leaf})
	m.RelayAccepted(installed.RelayCredential)
	refused("the old relay credential", credentials.Proof{NewSecret: true, Client: leaf})
	m.RelayAccepted(next.RelayCredential)
	if changed, err := m.Confirm(id1, credentials.Proof{NewSecret: true, Client: leaf}); !changed || err != nil {
		t.Fatalf("%v %v", changed, err)
	}
}

// Which certificates of the server's own authority still pass, and which rotation ones do.
func TestARotationOutdatesEarlierClientCertificates(t *testing.T) {
	c := &clock{time.Now()}
	ca, _, err := install.NewCA("vps-1", c.t.Add(-48*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	issued := func(at time.Time) *x509.Certificate {
		leaf, err := ca.IssueClient(at)
		if err != nil {
			t.Fatal(err)
		}
		return parse(t, string(leaf.CertPEM))
	}
	dir := t.TempDir()
	base := credentials.Set{Token: installed.Token, DeploySecret: installed.DeploySecret}
	m := open(t, dir, base, c)
	old := issued(c.t.Add(-24 * time.Hour))
	if !m.ClientAllowed(old) || len(m.ClientRoots()) != 0 {
		t.Fatal("before any rotation the server's authority is what counts")
	}

	rotate := func(id string, set credentials.Set) *x509.Certificate {
		t.Helper()
		r := rotation(id, set)
		r.Client, _ = clientCert(t, c.t)
		stored, err := m.Prepare(r)
		if err != nil {
			t.Fatal(err)
		}
		return parse(t, stored.Client.CertPEM)
	}
	set := credentials.Set{Token: next.Token, DeploySecret: next.DeploySecret}
	first := rotate(id1, set)
	if !m.ClientAllowed(old) || !m.ClientAllowed(first) || len(m.ClientRoots()) != 1 {
		t.Fatal("while it waits, the old certificate and the new one both pass")
	}
	if _, err := m.Confirm(id1, credentials.Proof{NewSecret: true, Client: first}); err != nil {
		t.Fatal(err)
	}
	m = open(t, dir, base, c)
	if m.ClientAllowed(old) {
		t.Error("the certificate from before the rotation still passes")
	}
	if !m.ClientAllowed(first) {
		t.Error("the pinned certificate is refused")
	}
	if !m.ClientAllowed(issued(c.t.Add(time.Minute))) {
		t.Error("a certificate issued since (enroll-code, a later install) must pass")
	}

	c.t = c.t.Add(time.Hour)
	second := rotate(id2, credentials.Set{Token: secret("1"), DeploySecret: secret("2")})
	if _, err := m.Confirm(id2, credentials.Proof{NewSecret: true, Client: second}); err != nil {
		t.Fatal(err)
	}
	if m.ClientAllowed(first) {
		t.Error("the previous rotation's certificate still passes")
	}
}

func TestADamagedFileStopsTheAgentInsteadOfBringingOldCredentialsBack(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, credentials.FileName)
	if err := os.WriteFile(path, []byte(`{"token":`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := credentials.Open(dir, installed, nil); err == nil {
		t.Fatal("a damaged file must be an error")
	}
	// Root reads it too: a link in its place is refused.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/etc/hostname", path); err != nil {
		t.Fatal(err)
	}
	if _, err := credentials.Load(path); err == nil {
		t.Fatal("a link must be refused")
	}
}

func clientCert(t *testing.T, now time.Time) (*credentials.ClientCert, *ecdsa.PrivateKey) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	cert, ca, err := install.PinnedClient(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}), now)
	if err != nil {
		t.Fatal(err)
	}
	return &credentials.ClientCert{CertPEM: string(cert), CAPEM: string(ca)}, key
}

func parse(t *testing.T, certPEM string) *x509.Certificate {
	t.Helper()
	block, _ := pem.Decode([]byte(certPEM))
	if block == nil {
		t.Fatal("no certificate")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	return cert
}
