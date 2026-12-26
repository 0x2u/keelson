package api

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/enroll"
	"github.com/0x2u/keelson/agent/internal/store"
)

// enrollPath is the one route that is reachable without a client certificate and without the bearer token: its only
// credential is the one-time code in the body.
const enrollPath = apitypes.Prefix + "/enroll"

// maxEnrollBody bounds the request: it holds a 32 character code.
const maxEnrollBody = 4 << 10

// Enroller redeems one-time enrolment codes. enroll.Service is one.
type Enroller interface {
	Redeem(ctx context.Context, code string) (enroll.Result, error)
}

// ServerTLSConfig is the listener's TLS configuration for mutual TLS: clients must present a certificate signed by
// the CA in clientCAPEM. With enrolment, the handshake also accepts a client with no certificate at all, because that
// is how a dashboard that was not given one yet reaches POST /v2/enroll; the handler chain then refuses it everywhere
// else (see frontGate), so the certificate remains mandatory for every other request. A certificate that is presented
// but not signed by that CA fails the handshake in both modes.
//
// roots, when not nil, adds authorities that can change while the agent runs: the ones of the client certificates a
// rotation pinned (credentials.Manager.ClientRoots). The connections that need them get a clone of the returned config,
// so the server's certificate must be set on it (Certificates or GetCertificate), not only passed to ServeTLS.
func ServerTLSConfig(clientCAPEM []byte, withEnrolment bool, roots func() []*x509.Certificate) (*tls.Config, error) {
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(clientCAPEM) {
		return nil, errors.New("no certificate in the client CA")
	}
	cfg := &tls.Config{MinVersion: tls.VersionTLS13, ClientCAs: pool, ClientAuth: tls.RequireAndVerifyClientCert, NextProtos: []string{"h2", "http/1.1"}}
	if withEnrolment {
		cfg.ClientAuth = tls.VerifyClientCertIfGiven
	}
	if roots != nil {
		cfg.GetConfigForClient = func(*tls.ClientHelloInfo) (*tls.Config, error) {
			extra := roots()
			if len(extra) == 0 {
				return nil, nil
			}
			// Cloned from cfg at this point, so that what the server set on it since (the certificate, ALPN) is kept.
			c := cfg.Clone()
			c.GetConfigForClient = nil
			c.ClientCAs = pool.Clone()
			for _, ca := range extra {
				c.ClientCAs.AddCert(ca)
			}
			return c, nil
		}
	}
	return cfg, nil
}

// verifiedClient reports whether the connection carries a client certificate the TLS layer verified.
func verifiedClient(r *http.Request) bool {
	return r.TLS != nil && len(r.TLS.VerifiedChains) > 0
}

// frontGate sits in front of everything else. When mutual TLS is configured it refuses, before any handler runs and
// for every path and method (unknown paths and 404s included), a request that does not carry a verified client
// certificate, except POST /v2/enroll while enrolment is enabled. Without it, accepting certificate-less handshakes
// for enrolment would silently downgrade mutual TLS to the bearer token.
func (s *Server) frontGate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		isEnrol := r.Method == http.MethodPost && r.URL.Path == enrollPath
		if isEnrol && s.d.Enroller != nil {
			s.enrol(w, r)
			return
		}
		if s.d.RequireClientCert && !verifiedClient(r) {
			writeError(w, apitypes.CodeUnauthorized, "client certificate required")
			return
		}
		if s.d.RequireClientCert && !s.creds.ClientAllowed(r.TLS.VerifiedChains[0][0]) {
			writeError(w, apitypes.CodeUnauthorized, "this client certificate was replaced by a rotation of the credentials")
			return
		}
		if isEnrol {
			writeError(w, apitypes.CodeNotFound, "enrolment is not enabled on this agent")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// enrol redeems a code. Unknown, used and expired codes get the same answer. Nothing secret is logged here: not the
// code, not what is handed out.
func (s *Server) enrol(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxEnrollBody)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	var req apitypes.EnrollRequest
	if err := dec.Decode(&req); err != nil || req.Code == "" {
		writeError(w, apitypes.CodeInvalid, "the body must be {\"code\": \"...\"}")
		return
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		writeError(w, apitypes.CodeInvalid, "the body must be {\"code\": \"...\"}")
		return
	}

	res, err := s.d.Enroller.Redeem(r.Context(), req.Code)
	var limited *enroll.RateLimitedError
	var invalid *enroll.InvalidError
	switch {
	case errors.As(err, &limited):
		w.Header().Set("Retry-After", strconv.Itoa(enroll.RetryAfterSeconds(limited.RetryAfter)))
		writeErrorStatus(w, http.StatusTooManyRequests, apitypes.CodeForbidden, "too many failed attempts: try again later")
	case errors.As(err, &invalid):
		// A code that was once valid (used, expired) is worth a line in the audit log; a guess is not: anyone could
		// fill the log with them.
		if invalid.Reason != enroll.ReasonUnknown {
			s.auditEnrol(r, invalid.ID, http.StatusForbidden, "rejected ("+invalid.Reason+")")
		}
		writeError(w, apitypes.CodeForbidden, enroll.ErrInvalid.Error())
	case err != nil:
		s.log.Error("enrolment failed", "err", err)
		writeError(w, apitypes.CodeInternal, "enrolment failed")
	default:
		s.auditEnrol(r, res.ID, http.StatusOK, "redeemed")
		writeJSON(w, r, http.StatusOK, apitypes.EnrollResponse(res.Credentials))
	}
}

// auditEnrol records an enrolment: the short hash of the code (never the code) and where the caller came from.
func (s *Server) auditEnrol(r *http.Request, id string, status int, what string) {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	e := store.AuditEntry{
		At: s.now().UTC(), Actor: "enrolment", IP: host, Method: r.Method, Path: r.URL.Path,
		Action: "enroll", Status: status, Detail: fmt.Sprintf("code %s %s", id, what),
	}
	if err := s.d.Store.AddAudit(context.WithoutCancel(r.Context()), e); err != nil {
		s.log.Error("record audit entry", "err", err)
	}
}
