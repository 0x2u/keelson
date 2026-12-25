// Package credentials holds what a dashboard authenticates with against this agent (the read token, the deploy secret,
// the relay credential, its client certificate) and replaces them without ever leaving the dashboard locked out.
//
// The agent starts from the files the installer wrote, which it cannot write itself. A rotation is kept in a file of
// its own in the data directory, in two steps: Prepare makes the new credentials valid ALONGSIDE the current ones, and
// Confirm, once the dashboard has proven the new ones work, makes them the only ones. A rotation that is not confirmed
// expires and leaves what was there. What the file holds wins over the start-up files until somebody writes a value
// into those that was never used before (a new installation, a new connection, an edit by hand).
package credentials

import (
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"
	"syscall"
	"time"
)

const (
	// FileName is the file of a rotation under the data directory.
	FileName = "credentials.json"
	// PendingTTL is how long new credentials work next to the current ones without being confirmed.
	PendingTTL = 30 * time.Minute
	// RotationCA is the subject of the single-use authority that certifies a rotated client certificate. A certificate
	// from it works only while it is the pinned one.
	RotationCA = "Keelson rotation CA"

	maxFile = 64 << 10
	// keptSuperseded is how many replaced values are remembered: far more than the start-up files can lag behind.
	keptSuperseded = 48
)

var (
	// ErrInvalid is a rotation that cannot be accepted as asked. Its message never carries a value.
	ErrInvalid = errors.New("invalid rotation")
	// ErrNoRotation is a rotation this agent does not hold: it expired, was aborted or replaced, or never arrived.
	ErrNoRotation = errors.New("no such rotation: it expired, was aborted or never arrived")
	// ErrNotProven refuses a confirmation that did not show the new credentials working.
	ErrNotProven = errors.New("the new credentials were not proven to work")
	// ErrStatic refuses a rotation on an agent with no place to keep it.
	ErrStatic = errors.New("this agent cannot rotate its credentials")

	// The values end up in files written by root and in headers: one line, no surprises.
	secretPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{32,256}$`)
	idPattern     = regexp.MustCompile(`^[0-9a-f]{16,64}$`)
)

// Set is what a dashboard and this agent authenticate with. RelayCredential is empty on a server that is reached
// directly.
type Set struct {
	Token           string `json:"token,omitempty"`
	DeploySecret    string `json:"deploy_secret,omitempty"`
	RelayCredential string `json:"relay_credential,omitempty"`
}

// ClientCert is a dashboard's client certificate the agent pins: the certificate and the single-use authority that
// signed it. Neither is secret.
type ClientCert struct {
	CertPEM string `json:"cert_pem"`
	CAPEM   string `json:"ca_pem"`
}

func (c *ClientCert) parse() (leaf, ca *x509.Certificate, err error) {
	for _, p := range []struct {
		pem string
		out **x509.Certificate
	}{{c.CertPEM, &leaf}, {c.CAPEM, &ca}} {
		block, _ := pem.Decode([]byte(p.pem))
		if block == nil {
			return nil, nil, errors.New("no certificate in PEM data")
		}
		if *p.out, err = x509.ParseCertificate(block.Bytes); err != nil {
			return nil, nil, err
		}
	}
	return leaf, ca, nil
}

// Rotation is new credentials that wait for their confirmation.
type Rotation struct {
	ID string `json:"id"`
	Set
	Client    *ClientCert `json:"client,omitempty"`
	ExpiresAt time.Time   `json:"expires_at"`
}

// State is the content of the file.
type State struct {
	// Set is what replaced the start-up files. Superseded are the SHA-256 of every value it replaced: a start-up file
	// that still holds one of those is out of date.
	Set
	Superseded []string    `json:"superseded,omitempty"`
	Client     *ClientCert `json:"client,omitempty"`
	RotationID string      `json:"rotation_id,omitempty"`
	RotatedAt  time.Time   `json:"rotated_at,omitzero"`
	Pending    *Rotation   `json:"pending,omitempty"`
}

// Load reads the file. A missing one is the zero state. The agent owns the file and root reads it too, so a link or
// anything that is not a small regular file is refused.
func Load(path string) (State, error) {
	var st State
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	defer f.Close()
	if fi, err := f.Stat(); err != nil || !fi.Mode().IsRegular() {
		return st, fmt.Errorf("%s is not a regular file", path)
	}
	b, err := io.ReadAll(io.LimitReader(f, maxFile+1))
	if err != nil {
		return st, err
	}
	// Starting from the files instead would bring back the credentials a rotation revoked: refuse.
	if len(b) > maxFile || json.Unmarshal(b, &st) != nil {
		return State{}, fmt.Errorf("%s is damaged: restore it, or delete it to go back to the credentials of the installation", path)
	}
	return st, nil
}

// Effective is what is in force for a server that started with base.
func (st State) Effective(base Set) Set {
	pick := func(override, start string) string {
		if override != "" && start != "" && slices.Contains(st.Superseded, digest(start)) && secretPattern.MatchString(override) {
			return override
		}
		return start
	}
	return Set{
		Token:           pick(st.Token, base.Token),
		DeploySecret:    pick(st.DeploySecret, base.DeploySecret),
		RelayCredential: pick(st.RelayCredential, base.RelayCredential),
	}
}

func digest(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func same(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

// Manager is the agent's live view. It is safe for concurrent use.
type Manager struct {
	path string
	base Set
	now  func() time.Time

	mu    sync.Mutex
	state State
	// relayProven is the relay credential the dashboard last greeted this process with.
	relayProven string
}

// Static is a manager for credentials that cannot be rotated.
func Static(base Set) *Manager { return &Manager{base: base, now: time.Now} }

// Open reads the rotation of a data directory, on top of the credentials the agent was started with. now may be nil.
func Open(dataDir string, base Set, now func() time.Time) (*Manager, error) {
	m := &Manager{path: filepath.Join(dataDir, FileName), base: base, now: now}
	if m.now == nil {
		m.now = time.Now
	}
	var err error
	if m.state, err = Load(m.path); err != nil {
		return nil, err
	}
	return m, nil
}

// CanRotate says whether new credentials can be taken.
func (m *Manager) CanRotate() bool { return m.path != "" }

// HasRelay says whether the agent connects out to a dashboard.
func (m *Manager) HasRelay() bool { return m.base.RelayCredential != "" }

// Current is what is in force, without what waits for confirmation.
func (m *Manager) Current() Set {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.state.Effective(m.base)
}

// pending is the rotation that waits, or nil. The lock is held.
func (m *Manager) pending() *Rotation {
	if p := m.state.Pending; p != nil && m.now().Before(p.ExpiresAt) {
		return p
	}
	return nil
}

// Secrets are the deploy secrets a signature may be made with: the current one, and the pending one or "".
func (m *Manager) Secrets() (current, pending string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p := m.pending(); p != nil {
		pending = p.DeploySecret
	}
	return m.state.Effective(m.base).DeploySecret, pending
}

// TokenOK reports whether a bearer token is the current one or the pending one.
func (m *Manager) TokenOK(token string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	// Digests, so that the comparison takes the same time whatever the length.
	got := digest(token)
	ok := same(got, digest(m.state.Effective(m.base).Token))
	if p := m.pending(); p != nil && same(got, digest(p.Token)) {
		ok = true
	}
	return ok
}

// Status is what may be said about the rotations: nothing secret.
type Status struct {
	RotationID string
	RotatedAt  time.Time
	Pending    *Rotation
}

// Status returns the last confirmed rotation and the one that waits, without its secrets.
func (m *Manager) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := Status{RotationID: m.state.RotationID, RotatedAt: m.state.RotatedAt}
	if p := m.pending(); p != nil {
		s.Pending = &Rotation{ID: p.ID, ExpiresAt: p.ExpiresAt, Client: p.Client}
	}
	return s
}

// Prepare takes new credentials, valid next to the current ones for PendingTTL. The same rotation again is answered
// with what it already holds (the answer was lost); another one replaces it.
func (m *Manager) Prepare(r Rotation) (Rotation, error) {
	if !m.CanRotate() {
		return Rotation{}, ErrStatic
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	cur := m.state.Effective(m.base)
	switch {
	case !idPattern.MatchString(r.ID):
		return Rotation{}, fmt.Errorf("%w: the id is 16 to 64 hex digits", ErrInvalid)
	case !secretPattern.MatchString(r.Token) || !secretPattern.MatchString(r.DeploySecret):
		return Rotation{}, fmt.Errorf("%w: the token and the deploy secret are 32 to 256 characters of base64url", ErrInvalid)
	case r.RelayCredential != "" && !secretPattern.MatchString(r.RelayCredential):
		return Rotation{}, fmt.Errorf("%w: the relay credential is 32 to 256 characters of base64url", ErrInvalid)
	case r.RelayCredential != "" && cur.RelayCredential == "":
		return Rotation{}, fmt.Errorf("%w: this server does not connect out to a dashboard, it has no relay credential", ErrInvalid)
	case r.Token == r.DeploySecret:
		return Rotation{}, fmt.Errorf("%w: the deploy secret must differ from the token", ErrInvalid)
	}
	if p := m.pending(); p != nil && p.ID == r.ID {
		if p.Set != r.Set {
			return Rotation{}, fmt.Errorf("%w: this id was used for other credentials", ErrInvalid)
		}
		return *p, nil
	}
	if m.state.RotationID == r.ID {
		return Rotation{}, fmt.Errorf("%w: this rotation was already confirmed", ErrInvalid)
	}
	for _, v := range []string{r.Token, r.DeploySecret, r.RelayCredential} {
		if v == "" {
			continue
		}
		if v == cur.Token || v == cur.DeploySecret || v == cur.RelayCredential || slices.Contains(m.state.Superseded, digest(v)) {
			return Rotation{}, fmt.Errorf("%w: a rotation needs values that were never used", ErrInvalid)
		}
	}
	if r.Client != nil {
		if _, _, err := r.Client.parse(); err != nil {
			return Rotation{}, fmt.Errorf("%w: the client certificate is unreadable", ErrInvalid)
		}
	}
	r.ExpiresAt = m.now().Add(PendingTTL).UTC()
	next := m.state
	next.Pending = &r
	if err := m.save(next); err != nil {
		return Rotation{}, err
	}
	return r, nil
}

// Proof is what a confirmation showed of the new credentials.
type Proof struct {
	// NewSecret: the request was signed with the pending deploy secret.
	NewSecret bool
	// Client is the certificate the request came with, or nil.
	Client *x509.Certificate
}

// Confirm makes the pending credentials the only ones. changed is false when that rotation was confirmed already. It
// asks to have seen them work: the signature of the new secret, the new client certificate when one was made, and the
// dashboard's greeting of the new relay credential.
func (m *Manager) Confirm(id string, proof Proof) (changed bool, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p := m.pending()
	if p == nil || p.ID != id {
		if id != "" && id == m.state.RotationID {
			return false, nil
		}
		return false, ErrNoRotation
	}
	if !proof.NewSecret {
		return false, fmt.Errorf("%w: sign the confirmation with the new deploy secret", ErrNotProven)
	}
	if p.Client != nil {
		leaf, _, err := p.Client.parse()
		if err != nil {
			return false, err
		}
		if proof.Client == nil || !proof.Client.Equal(leaf) {
			return false, fmt.Errorf("%w: send the confirmation with the new client certificate", ErrNotProven)
		}
	}
	if p.RelayCredential != "" && m.relayProven != p.RelayCredential {
		return false, fmt.Errorf("%w: the dashboard has not accepted a connection made with the new relay credential yet", ErrNotProven)
	}

	old := m.state.Effective(m.base)
	next := m.state
	next.Superseded = slices.Clone(next.Superseded)
	supersede := func(values ...string) {
		for _, v := range values {
			if v == "" {
				continue
			}
			// Moved to the end when it is there already, so that what a running agent started with is never dropped.
			d := digest(v)
			next.Superseded = append(slices.DeleteFunc(next.Superseded, func(s string) bool { return s == d }), d)
		}
	}
	supersede(m.base.Token, old.Token, m.base.DeploySecret, old.DeploySecret, m.base.RelayCredential, old.RelayCredential)
	if n := len(next.Superseded); n > keptSuperseded {
		next.Superseded = next.Superseded[n-keptSuperseded:]
	}
	next.Set = p.Set
	if next.RelayCredential == "" {
		next.RelayCredential = old.RelayCredential
	}
	if p.Client != nil {
		next.Client = p.Client
	}
	next.RotationID, next.RotatedAt, next.Pending = p.ID, m.now().UTC(), nil
	if err := m.save(next); err != nil {
		return false, err
	}
	return true, nil
}

// Abort drops the pending rotation id; one that is not there is not an error.
func (m *Manager) Abort(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state.Pending == nil || m.state.Pending.ID != id {
		return nil
	}
	next := m.state
	next.Pending = nil
	return m.save(next)
}

// ClientAllowed decides about a client certificate the TLS layer verified. A pinned one (current or pending) is. Another
// one from the server's authority is, when no rotation made it obsolete: it was issued after the pinned one (an
// enrolment code or an installation made since). A rotation's certificate that is not pinned any more is not.
func (m *Manager) ClientAllowed(leaf *x509.Certificate) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	var floor time.Time
	if c := m.state.Client; c != nil {
		pinned, _, err := c.parse()
		if err != nil {
			return false
		}
		if leaf.Equal(pinned) {
			return true
		}
		floor = pinned.NotBefore
	}
	if p := m.pending(); p != nil && p.Client != nil {
		if pinned, _, err := p.Client.parse(); err == nil && leaf.Equal(pinned) {
			return true
		}
	}
	return leaf.Issuer.CommonName != RotationCA && !leaf.NotBefore.Before(floor)
}

// ClientRoots are the authorities of the pinned client certificates, which the listener trusts next to the server's.
func (m *Manager) ClientRoots() []*x509.Certificate {
	m.mu.Lock()
	defer m.mu.Unlock()
	certs := []*ClientCert{m.state.Client}
	if p := m.pending(); p != nil {
		certs = append(certs, p.Client)
	}
	var out []*x509.Certificate
	for _, c := range certs {
		if c == nil {
			continue
		}
		if _, ca, err := c.parse(); err == nil {
			out = append(out, ca)
		}
	}
	return out
}

// RelayCandidates are the relay credentials to connect with, the preferred one first: a pending one is used as soon as
// there is one (that is how the dashboard proves it), the current one stays behind it until it is confirmed.
func (m *Manager) RelayCandidates() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	cur := m.state.Effective(m.base).RelayCredential
	if p := m.pending(); p != nil && p.RelayCredential != "" {
		return []string{p.RelayCredential, cur}
	}
	return []string{cur}
}

// RelayAccepted records that the dashboard greeted a connection made with this credential.
func (m *Manager) RelayAccepted(credential string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.relayProven = credential
}

// save replaces the file and, once it is on disk, the state in memory. The lock is held.
func (m *Manager) save(next State) error {
	b, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(m.path)
	f, err := os.CreateTemp(dir, ".credentials-*") // created 0600
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(append(b, '\n'))
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(f.Name(), m.path)
	}
	if err != nil {
		return fmt.Errorf("write the rotation: %w", err)
	}
	// From here the file says it: the memory does too. A confirmed rotation must also survive a power cut, so the
	// directory is synced; a file system that cannot is not a reason to undo what is written.
	m.state = next
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		d.Close()
	}
	return nil
}
