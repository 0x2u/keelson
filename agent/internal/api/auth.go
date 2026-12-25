package api

import (
	"context"
	"net/http"
	"strings"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

const healthPath = apitypes.Prefix + "/health"

// authenticate checks the credential of every request but the liveness probe, so that an unauthenticated caller cannot
// enumerate routes. Reads use the bearer token, compared through SHA-256 digests in constant time. A request that changes
// something (POST, PUT, PATCH, DELETE) is instead authenticated by its HMAC signature, in this one place: a route cannot
// forget to check it, and the read token does not authorize changes. During a rotation the pending credentials are
// accepted next to the current ones.
func (s *Server) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == healthPath {
			next.ServeHTTP(w, r)
			return
		}
		if changesState(r.Method) {
			s.verifySigned(w, r, next)
			return
		}
		// Taken before the check: a rotation confirmed in between ends this read too.
		generation := s.currentGeneration()
		got, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || !s.creds.TokenOK(got) {
			s.log.Warn("unauthorized request", "method", r.Method, "path", r.URL.Path, "remote", r.RemoteAddr)
			w.Header().Set("WWW-Authenticate", `Bearer realm="keelson-agent"`)
			writeError(w, apitypes.CodeUnauthorized, "unauthorized")
			return
		}
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		defer context.AfterFunc(generation, cancel)()
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (s *Server) currentGeneration() context.Context {
	s.genMu.Lock()
	defer s.genMu.Unlock()
	return s.generation
}

// revokeReads ends the reads that are open: whoever still holds good credentials asks again.
func (s *Server) revokeReads() {
	s.genMu.Lock()
	defer s.genMu.Unlock()
	s.rotated()
	s.generation, s.rotated = context.WithCancel(context.Background())
}

// changesState reports whether a method may change something: those must be signed.
func changesState(method string) bool {
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch:
		return true
	}
	return false
}
