package api

import (
	"bufio"
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/credentials"
	"github.com/0x2u/keelson/agent/internal/install"
)

const (
	rotationID = "0123456789abcdef0123456789abcdef"
	newToken   = "new-token-0123456789abcdef0123456789abcdef"
	newSecret  = "new-secret-0123456789abcdef0123456789abcdef"
)

// mtlsRig is an agent as installed: TLS, client certificates, and a rotation kept in a data directory.
type mtlsRig struct {
	t       *testing.T
	r       *rig
	creds   *credentials.Manager
	srv     *httptest.Server
	rotated int
	nonce   int
}

// dashboard is one set of what a dashboard authenticates with.
type dashboardCreds struct {
	token, secret string
	cert          tls.Certificate
}

func newMTLSRig(t *testing.T) (*mtlsRig, dashboardCreds) {
	t.Helper()
	ca, _, err := install.NewCA("node-a", time.Now().Add(-48*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	server, err := ca.IssueServer([]string{"127.0.0.1"}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	client, err := ca.IssueClient(time.Now().Add(-24 * time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	creds, err := credentials.Open(t.TempDir(), credentials.Set{Token: testToken, DeploySecret: testSecret}, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := &mtlsRig{t: t, creds: creds}
	m.r = newRig(t, func(r *rig) {
		r.deps.Credentials, r.deps.RequireClientCert = creds, true
		r.deps.OnRotated = func() { m.rotated++ }
	})
	cfg, err := ServerTLSConfig(ca.PEM, false, creds.ClientRoots)
	if err != nil {
		t.Fatal(err)
	}
	serverCert, err := tls.X509KeyPair(server.CertPEM, server.KeyPEM)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Certificates = []tls.Certificate{serverCert}
	m.srv = httptest.NewUnstartedServer(m.r.api)
	m.srv.TLS = cfg
	m.srv.StartTLS()
	t.Cleanup(m.srv.Close)
	cert, err := tls.X509KeyPair(client.CertPEM, client.KeyPEM)
	if err != nil {
		t.Fatal(err)
	}
	return m, dashboardCreds{testToken, testSecret, cert}
}

func (m *mtlsRig) client(d dashboardCreds) *http.Client {
	return &http.Client{Transport: &http.Transport{DisableKeepAlives: true, TLSClientConfig: &tls.Config{
		InsecureSkipVerify: true, // the server's certificate is not what is tested here
		GetClientCertificate: func(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
			return &d.cert, nil // whatever authorities the server names
		},
	}}}
}

// do sends a request as that dashboard would: the token for a read, a signature for a write. A status of 0 is a refused
// handshake.
func (m *mtlsRig) do(d dashboardCreds, method, path string, body any) (int, []byte) {
	m.t.Helper()
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(body)
	}
	req, err := http.NewRequest(method, m.srv.URL+path, bytes.NewReader(raw))
	if err != nil {
		m.t.Fatal(err)
	}
	if method == http.MethodGet {
		req.Header.Set("Authorization", "Bearer "+d.token)
	} else {
		m.nonce++
		now, nonce := time.Now().Unix(), "mtls-nonce-"+strconv.Itoa(m.nonce)
		req.Header.Set(HeaderTimestamp, strconv.FormatInt(now, 10))
		req.Header.Set(HeaderNonce, nonce)
		req.Header.Set(HeaderSignature, Sign(d.secret, now, nonce, method, path, raw))
	}
	res, err := m.client(d).Do(req)
	if err != nil {
		return 0, nil
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, b
}

func (m *mtlsRig) reads(d dashboardCreds) int {
	status, _ := m.do(d, "GET", "/v2/info", nil)
	return status
}

// prepare asks for a rotation and returns the credentials a dashboard would then hold.
func (m *mtlsRig) prepare(old dashboardCreds) dashboardCreds {
	m.t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		m.t.Fatal(err)
	}
	pub, _ := x509.MarshalPKIXPublicKey(&key.PublicKey)
	status, body := m.do(old, "POST", "/v2/server/credentials/rotation", apitypes.RotationRequest{
		ID: rotationID, Token: newToken, DeploySecret: newSecret,
		ClientPublicKeyPEM: string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pub})),
	})
	if status != http.StatusOK {
		m.t.Fatalf("prepare: %d %s", status, body)
	}
	if strings.Contains(string(body), newToken) || strings.Contains(string(body), newSecret) {
		m.t.Fatalf("the answer repeats a secret: %s", body)
	}
	var view apitypes.ServerCredentials
	if err := json.Unmarshal(body, &view); err != nil || view.Pending == nil || view.Pending.ID != rotationID {
		m.t.Fatalf("%s %v", body, err)
	}
	block, _ := pem.Decode([]byte(view.Pending.ClientCertPEM))
	return dashboardCreds{newToken, newSecret, tls.Certificate{Certificate: [][]byte{block.Bytes}, PrivateKey: key}}
}

const confirmPath = "/v2/server/credentials/rotation/" + rotationID + "/confirm"

func TestRotationOverMutualTLS(t *testing.T) {
	m, old := newMTLSRig(t)
	if got := m.reads(old); got != http.StatusOK {
		t.Fatalf("before: %d", got)
	}
	next := m.prepare(old)
	// Both work until the confirmation.
	if m.reads(old) != http.StatusOK || m.reads(next) != http.StatusOK {
		t.Fatalf("both must work: old %d new %d", m.reads(old), m.reads(next))
	}

	// A confirmation must show the new secret and the new certificate.
	if status, body := m.do(old, "POST", confirmPath, nil); status != http.StatusConflict {
		t.Errorf("confirmed with the old credentials: %d %s", status, body)
	}
	if status, body := m.do(dashboardCreds{newToken, newSecret, old.cert}, "POST", confirmPath, nil); status != http.StatusConflict {
		t.Errorf("confirmed with the old certificate: %d %s", status, body)
	}

	// A read stream opened with the old credentials ends with them.
	req, _ := http.NewRequest("GET", m.srv.URL+"/v2/events", nil)
	req.Header.Set("Authorization", "Bearer "+old.token)
	stream, err := m.client(old).Do(req)
	if err != nil || stream.StatusCode != http.StatusOK {
		t.Fatal(err)
	}
	defer stream.Body.Close()
	ended := make(chan struct{})
	go func() {
		for sc := bufio.NewScanner(stream.Body); sc.Scan(); {
		}
		close(ended)
	}()

	if status, body := m.do(next, "POST", confirmPath, nil); status != http.StatusOK {
		t.Fatalf("confirm: %d %s", status, body)
	}
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Error("the stream of the old credentials goes on")
	}
	if m.rotated != 1 {
		t.Errorf("OnRotated ran %d times", m.rotated)
	}
	if got := m.reads(next); got != http.StatusOK {
		t.Errorf("new credentials after confirmation: %d", got)
	}
	// Old token, old secret and old certificate, together and one by one.
	for name, d := range map[string]dashboardCreds{
		"old":             old,
		"old token":       {old.token, next.secret, next.cert},
		"old certificate": {next.token, next.secret, old.cert},
	} {
		if got := m.reads(d); got != http.StatusUnauthorized && got != 0 {
			t.Errorf("%s still reads: %d", name, got)
		}
	}
	if status, _ := m.do(dashboardCreds{next.token, old.secret, next.cert}, "DELETE", "/v2/server/credentials/rotation/"+rotationID, nil); status != http.StatusUnauthorized {
		t.Errorf("the old deploy secret still signs: %d", status)
	}
	// The answer of the confirmation was lost: asking again is fine.
	if status, body := m.do(next, "POST", confirmPath, nil); status != http.StatusOK {
		t.Errorf("a repeated confirmation: %d %s", status, body)
	}
}

func TestAbortedRotationKeepsOnlyTheOldCredentials(t *testing.T) {
	m, old := newMTLSRig(t)
	next := m.prepare(old)
	if status, body := m.do(old, "DELETE", "/v2/server/credentials/rotation/"+rotationID, nil); status != http.StatusOK {
		t.Fatalf("abort: %d %s", status, body)
	}
	if m.reads(old) != http.StatusOK {
		t.Error("the old credentials are gone")
	}
	if got := m.reads(next); got == http.StatusOK {
		t.Error("the aborted credentials still work")
	}
	if status, _ := m.do(old, "POST", confirmPath, nil); status != http.StatusNotFound {
		t.Errorf("confirming an aborted rotation: %d", status)
	}
	if m.rotated != 0 {
		t.Error("nothing was rotated")
	}
}

// The read token authorizes no change, a rotation least of all, and a captured request cannot be sent twice.
func TestRotationNeedsASignatureAndRefusesReplays(t *testing.T) {
	creds, err := credentials.Open(t.TempDir(), credentials.Set{Token: testToken, DeploySecret: testSecret}, nil)
	if err != nil {
		t.Fatal(err)
	}
	r := newRig(t, func(r *rig) { r.deps.Credentials = creds })
	body := apitypes.RotationRequest{ID: rotationID, Token: newToken, DeploySecret: newSecret}
	raw, _ := json.Marshal(body)

	a := r.send("POST", "/v2/server/credentials/rotation", raw, map[string]string{"Authorization": "Bearer " + testToken})
	if a.status != http.StatusUnauthorized {
		t.Fatalf("the read token rotated: %d %s", a.status, a.body)
	}
	now := time.Now().Unix()
	signedWithToken := map[string]string{HeaderTimestamp: strconv.FormatInt(now, 10), HeaderNonce: "token-as-secret",
		HeaderSignature: Sign(testToken, now, "token-as-secret", "POST", "/v2/server/credentials/rotation", raw)}
	if a := r.send("POST", "/v2/server/credentials/rotation", raw, signedWithToken); a.status != http.StatusUnauthorized {
		t.Fatalf("a signature made with the token: %d", a.status)
	}
	if creds.TokenOK(newToken) {
		t.Fatal("a refused request prepared a rotation")
	}

	signed := map[string]string{HeaderTimestamp: strconv.FormatInt(now, 10), HeaderNonce: "replayed-nonce",
		HeaderSignature: Sign(testSecret, now, "replayed-nonce", "POST", "/v2/server/credentials/rotation", raw)}
	if a := r.send("POST", "/v2/server/credentials/rotation", raw, signed); a.status != http.StatusOK {
		t.Fatalf("%d %s", a.status, a.body)
	}
	if a := r.send("POST", "/v2/server/credentials/rotation", raw, signed); a.status != http.StatusUnauthorized {
		t.Fatalf("replayed: %d %s", a.status, a.body)
	}
	// An agent without client certificates makes none.
	body.ID, body.ClientPublicKeyPEM = "ffffffffffffffffffffffffffffffff", "x"
	if a := r.sign("POST", "/v2/server/credentials/rotation", body); a.status != http.StatusBadRequest {
		t.Errorf("a client key without mutual TLS: %d %s", a.status, a.body)
	}

	entries, err := r.st.Audit(t.Context(), 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, e := range entries {
		if strings.Contains(e.Detail, newToken) || strings.Contains(e.Detail, newSecret) {
			t.Errorf("the audit log holds a secret: %+v", e)
		}
		found = found || e.Action == "credentials.rotate" && e.Status == http.StatusOK
	}
	if !found {
		t.Errorf("no audit entry: %+v", entries)
	}
	if strings.Contains(r.logs.String(), newSecret) || strings.Contains(r.logs.String(), newToken) {
		t.Error("the log holds a secret")
	}
}
