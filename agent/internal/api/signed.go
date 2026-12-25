package api

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

// Headers carrying a signed request's proof.
const (
	HeaderTimestamp = "X-Keelson-Timestamp"
	HeaderNonce     = "X-Keelson-Nonce"
	HeaderSignature = "X-Keelson-Signature"
)

const (
	// MaxSkew is how far a request timestamp may be from the agent's clock.
	MaxSkew = 5 * time.Minute
	// maxSignedBody bounds the body of a signed request; the documents and the secrets, which may be large, have maxBigBody.
	maxSignedBody = 64 << 10
	maxBigBody    = 2 << 20
)

// Sign returns the signature of a request: the hex HMAC-SHA256, keyed with
// secret, of
//
//	<unix timestamp> \n <nonce> \n <METHOD> \n <request URI with query> \n <hex sha256 of body>
//
// Callers send it in X-Keelson-Signature with the timestamp in X-Keelson-Timestamp and the nonce in X-Keelson-Nonce. The
// timestamp bounds the lifetime of a captured request, the nonce makes two identical requests of the same second two
// different signatures, and the agent refuses a signature it has already served.
func Sign(secret string, ts int64, nonce, method, requestURI string, body []byte) string {
	sum := sha256.Sum256(body)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(strconv.FormatInt(ts, 10) + "\n" + nonce + "\n" + method + "\n" + requestURI + "\n" + hex.EncodeToString(sum[:])))
	return hex.EncodeToString(mac.Sum(nil))
}

// pendingSignatureKey marks a request signed with the deploy secret of a rotation that waits for its confirmation.
type pendingSignatureKey struct{}

// verifySigned authenticates a POST with its HMAC signature. On success the
// request body is restored for the handler.
func (s *Server) verifySigned(w http.ResponseWriter, r *http.Request, next http.Handler) {
	deny := func(reason string) {
		s.log.Warn("rejected signed request", "reason", reason, "method", r.Method, "path", r.URL.Path, "remote", r.RemoteAddr)
		writeError(w, apitypes.CodeUnauthorized, "unauthorized")
	}

	ts, err := strconv.ParseInt(r.Header.Get(HeaderTimestamp), 10, 64)
	if err != nil {
		deny("missing or invalid timestamp")
		return
	}
	now := s.now()
	if d := now.Sub(time.Unix(ts, 0)); d > MaxSkew || d < -MaxSkew {
		deny("timestamp outside the allowed window")
		return
	}
	// The nonce is the caller's: any printable, newline-free string of 8 to 64 bytes, which no two requests share.
	nonce := r.Header.Get(HeaderNonce)
	if len(nonce) < 8 || len(nonce) > 64 || strings.ContainsAny(nonce, "\n\r") {
		deny("missing or malformed nonce")
		return
	}
	got, err := hex.DecodeString(r.Header.Get(HeaderSignature))
	if err != nil || len(got) != sha256.Size {
		deny("missing or malformed signature")
		return
	}

	// An artifact archive is not read here: the signature covers the request without it, and the handler checks the
	// archive against the SHA-256 that the signed query announces.
	streamed := isArtifactImport(r) || isAgentUpdate(r) || isDashboardBackup(r)
	var body []byte
	if !streamed {
		limit := int64(maxSignedBody)
		if bigBody(r) {
			limit = maxBigBody
		}
		body, err = io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
		if err != nil {
			writeErrorStatus(w, http.StatusRequestEntityTooLarge, apitypes.CodeInvalid, "request body too large")
			return
		}
	}
	signedWith := func(secret string) bool {
		want, _ := hex.DecodeString(Sign(secret, ts, nonce, r.Method, r.URL.RequestURI(), body))
		return hmac.Equal(got, want)
	}
	current, pending := s.creds.Secrets()
	withPending := pending != "" && signedWith(pending)
	if !withPending && !signedWith(current) {
		deny("bad signature")
		return
	}
	if withPending {
		r = r.WithContext(context.WithValue(r.Context(), pendingSignatureKey{}, true))
	}

	// Only a valid signature is recorded, so unauthenticated traffic cannot
	// grow the table.
	fresh, err := s.d.Store.RecordRequest(r.Context(), hex.EncodeToString(got), now, now.Add(2*MaxSkew))
	if err != nil {
		s.log.Error("record signed request", "err", err)
		if diskFull(err) {
			// The replay table is written before anything runs, so on a full disk every signed action fails here, the ones
			// that would help included. Say what is wrong instead of "internal error": the way out is on the server.
			writeErrorStatus(w, http.StatusInsufficientStorage, apitypes.CodeUnavailable, fullDiskMessage)
			return
		}
		writeError(w, apitypes.CodeInternal, "internal error")
		return
	}
	if !fresh {
		deny("replayed request")
		return
	}

	if !streamed {
		r.Body = io.NopCloser(bytes.NewReader(body))
	}
	if s.d.Engine == nil {
		writeError(w, apitypes.CodeForbidden, "this agent is read-only: it has no engine to act with")
		return
	}
	s.serveIdempotent(w, r, func(w http.ResponseWriter) { s.serveAudited(w, r, next) })
}

// fullDiskMessage says what is wrong when the agent cannot write: the way out is on the server.
const fullDiskMessage = "the agent's disk is full, so it cannot record the request: free space on the server (docker image prune -f, old logs), then retry"

// bigBody says the request may carry a document or a set of secrets, which can exceed an ordinary body.
func bigBody(r *http.Request) bool {
	p := r.URL.Path
	return p == apitypes.Prefix+"/secrets" || strings.HasSuffix(p, "/config") || strings.HasSuffix(p, "/config/validate")
}

// isArtifactImport says the request carries an archive as its body.
func isArtifactImport(r *http.Request) bool {
	return r.Method == http.MethodPut && r.URL.Path == apitypes.Prefix+"/artifacts/import"
}

// isAgentUpdate says the request carries the agent's new binary as its body.
func isAgentUpdate(r *http.Request) bool {
	return r.Method == http.MethodPut && r.URL.Path == apitypes.Prefix+"/server/update"
}

// isDashboardBackup says the request carries the copy of a dashboard's data as its body.
func isDashboardBackup(r *http.Request) bool {
	return r.Method == http.MethodPut && r.URL.Path == apitypes.Prefix+"/server/dashboard-backup"
}

// diskFull says whether a database error is the disk running out of room (SQLITE_FULL).
func diskFull(err error) bool {
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "database or disk is full") || strings.Contains(msg, "no space left on device")
}
