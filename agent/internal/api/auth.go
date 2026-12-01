package api

import (
	"crypto/sha256"
	"crypto/subtle"
	"net/http"
	"strings"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

const healthPath = apitypes.Prefix + "/health"

// authenticate checks the credential of every request but the liveness probe, so that an unauthenticated caller cannot
// enumerate routes. Reads use the bearer token, compared through SHA-256 digests in constant time. A request that changes
// something (POST, PUT, PATCH, DELETE) is instead authenticated by its HMAC signature, in this one place: a route cannot
// forget to check it, and the read token does not authorize changes.
func (s *Server) authenticate(next http.Handler) http.Handler {
	want := sha256.Sum256([]byte(s.d.Token))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == healthPath {
			next.ServeHTTP(w, r)
			return
		}
		if changesState(r.Method) {
			s.verifySigned(w, r, next)
			return
		}
		got, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		sum := sha256.Sum256([]byte(got))
		if !ok || subtle.ConstantTimeCompare(sum[:], want[:]) != 1 {
			s.log.Warn("unauthorized request", "method", r.Method, "path", r.URL.Path, "remote", r.RemoteAddr)
			w.Header().Set("WWW-Authenticate", `Bearer realm="keelson-agent"`)
			writeError(w, apitypes.CodeUnauthorized, "unauthorized")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// changesState reports whether a method may change something: those must be signed.
func changesState(method string) bool {
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch:
		return true
	}
	return false
}
