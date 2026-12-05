package api

import (
	"bytes"
	"context"
	"errors"
	"net/http"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/store"
)

// maxRememberedBody bounds an answer kept for replay.
const maxRememberedBody = 1 << 20

// maxIdempotencyKey bounds the key a caller picks.
const maxIdempotencyKey = 200

// serveIdempotent runs serve, or replays the recorded answer when the request repeats an Idempotency-Key already used with
// the same method and path. A request with no key runs as it is. Requests that stream (an artifact) are never recorded: their
// answer is the archive.
func (s *Server) serveIdempotent(w http.ResponseWriter, r *http.Request, serve func(http.ResponseWriter)) {
	key := r.Header.Get(apitypes.HeaderIdempotencyKey)
	if key == "" || isArtifactImport(r) || isAgentUpdate(r) || r.URL.Path == apitypes.Prefix+"/artifacts/export" {
		serve(w)
		return
	}
	if len(key) > maxIdempotencyKey {
		writeError(w, apitypes.CodeInvalid, "the idempotency key is too long")
		return
	}
	// A retry that arrives while the first attempt still runs waits for its answer.
	defer s.idem.lock(key)()

	path := r.URL.EscapedPath()
	cached, ok, err := s.d.Store.Idempotent(r.Context(), key, r.Method, path, s.now())
	switch {
	case errors.Is(err, store.ErrIdempotencyConflict):
		writeError(w, apitypes.CodeConflict, "this idempotency key was used for another request")
		return
	case err != nil:
		s.fail(w, r, err)
		return
	case ok:
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set(apitypes.HeaderIdempotentReplay, "true")
		w.WriteHeader(cached.Status)
		_, _ = w.Write(cached.Body)
		return
	}

	rec := &capture{ResponseWriter: w}
	serve(rec)
	if rec.rememberable() {
		// The request has been answered: a failure to record it must not turn into an error for the caller.
		if err := s.d.Store.RememberIdempotent(context.WithoutCancel(r.Context()), key, r.Method, path, rec.statusCode(), rec.buf.Bytes(), s.now()); err != nil {
			s.log.Error("record idempotency key", "err", err)
		}
	}
}

// capture keeps a copy of the answer.
type capture struct {
	http.ResponseWriter
	status   int
	buf      bytes.Buffer
	overflow bool
}

func (c *capture) WriteHeader(code int) {
	if c.status == 0 {
		c.status = code
	}
	c.ResponseWriter.WriteHeader(code)
}

func (c *capture) Write(b []byte) (int, error) {
	if c.status == 0 {
		c.status = http.StatusOK
	}
	if c.buf.Len()+len(b) > maxRememberedBody {
		c.overflow = true
	} else {
		c.buf.Write(b)
	}
	return c.ResponseWriter.Write(b)
}

func (c *capture) Unwrap() http.ResponseWriter { return c.ResponseWriter }

func (c *capture) statusCode() int {
	if c.status == 0 {
		return http.StatusOK
	}
	return c.status
}

// rememberable says the answer is one a retry should get again: a success, or a refusal that will not change. A conflict
// and a busy answer are not (the retry is how the caller waits it out), nor is a failure of the agent.
func (c *capture) rememberable() bool {
	st := c.statusCode()
	if c.overflow || st >= 500 {
		return false
	}
	return st < 300 || (st >= 400 && st != http.StatusConflict && st != http.StatusTooManyRequests && st != http.StatusRequestEntityTooLarge)
}
