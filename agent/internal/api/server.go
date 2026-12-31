// Package api is the agent's HTTP API, version 2. It registers exactly the routes of apitypes.Endpoints: reads need the
// bearer token (and the client certificate when mutual TLS is on), writes the HMAC signature of the request with the deploy
// secret, and the liveness probe and the redemption of an enrolment code need neither. The types of every answer are the
// ones of package apitypes.
package api

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/credentials"
	"github.com/0x2u/keelson/agent/internal/hostcheck"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

const (
	requestTimeout   = 10 * time.Second
	defaultMaxStream = 32
)

// Server is the agent's API. It is an http.Handler.
type Server struct {
	d       Deps
	log     *slog.Logger
	now     func() time.Time
	started time.Time
	streams chan struct{}
	host    func(diskPaths ...string) sysinfo.Host
	// hostCheck looks at the machine itself (GET /v2/system/health).
	hostCheck *hostcheck.Checker
	handler   http.Handler
	idem      keyedLock
	// updating is held while a binary is received for the host's updater: one update at a time.
	updating sync.Mutex

	creds *credentials.Manager
	// generation ends when a rotation is confirmed, and with it the reads the old credentials opened (a log or event
	// stream would otherwise go on for as long as its holder likes).
	genMu      sync.Mutex
	generation context.Context
	rotated    context.CancelFunc

	// The engine's disk accounting is slow and serialised on its side: one answer is shared for diskUsageTTL.
	dfMu   sync.Mutex
	dfAt   time.Time
	dfData *apitypes.DiskUsage
}

// CheckCredentials refuses a bearer token or a deploy secret that is too short, and two that are the same. The agent asks
// before it starts anything: a refusal after the engine is running would have deployed and reconfigured the proxy first.
func CheckCredentials(token, deploySecret string) error {
	if len(token) < MinTokenLength {
		return fmt.Errorf("api token must be at least %d characters", MinTokenLength)
	}
	if len(deploySecret) < MinTokenLength {
		return fmt.Errorf("deploy secret must be at least %d characters", MinTokenLength)
	}
	if deploySecret == token {
		return errors.New("deploy secret must differ from the API token")
	}
	return nil
}

// New builds the API. It fails when a credential is too short, when the two credentials are the same, when enrolment is
// asked without mutual TLS, and when the table of endpoints and the handlers do not match.
func New(d Deps) (*Server, error) {
	creds := d.Credentials
	if creds == nil {
		creds = credentials.Static(credentials.Set{Token: d.Token, DeploySecret: d.DeploySecret})
	}
	cur := creds.Current()
	if err := CheckCredentials(cur.Token, cur.DeploySecret); err != nil {
		return nil, err
	}
	if d.Enroller != nil && !d.RequireClientCert {
		// Without the gate, accepting certificate-less handshakes for enrolment would leave only the bearer token.
		return nil, errors.New("enrolment requires mutual TLS (RequireClientCert)")
	}
	if d.Store == nil || d.Config == nil || d.Secrets == nil {
		return nil, errors.New("the API needs a store, a configuration manager and a secrets store")
	}
	s := &Server{d: d, creds: creds, log: d.Logger, now: d.Now, started: d.StartedAt, host: d.Host, hostCheck: d.HostCheck}
	s.generation, s.rotated = context.WithCancel(context.Background())
	if s.log == nil {
		s.log = slog.Default()
	}
	if s.now == nil {
		s.now = time.Now
	}
	if s.started.IsZero() {
		s.started = s.now()
	}
	if s.host == nil {
		s.host = func(diskPaths ...string) sysinfo.Host { return sysinfo.Read(sysinfo.ProcDir(), diskPaths...) }
	}
	if s.hostCheck == nil {
		s.hostCheck = hostcheck.New()
	}
	if s.hostCheck.Containers == nil && d.Docker != nil {
		s.hostCheck.Containers = s.containerFacts
	}
	max := d.MaxStreams
	if max <= 0 {
		max = defaultMaxStream
	}
	s.streams = make(chan struct{}, max)

	mux, err := s.routes()
	if err != nil {
		return nil, err
	}
	s.handler = s.logRequests(s.frontGate(s.authenticate(jsonErrors(mux))))
	return s, nil
}

// Handler is the http.Handler to serve.
func (s *Server) Handler() http.Handler { return s.handler }

// ServeHTTP implements http.Handler.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.handler.ServeHTTP(w, r) }

// handlers maps "METHOD /path" of apitypes.Endpoints to what serves it.
func (s *Server) handlers() map[string]http.HandlerFunc {
	h := map[string]http.HandlerFunc{}
	s.serverRoutes(h)
	s.projectRoutes(h)
	s.serviceRoutes(h)
	s.deploymentRoutes(h)
	s.environmentRoutes(h)
	s.databaseRoutes(h)
	s.secretRoutes(h)
	s.proxyRoutes(h)
	s.trafficRoutes(h)
	s.activityRoutes(h)
	s.siteRoutes(h)
	s.artifactRoutes(h)
	s.updateRoutes(h)
	s.restartRoutes(h)
	s.credentialRoutes(h)
	return h
}

// routes registers one handler per endpoint of the table, and nothing else.
func (s *Server) routes() (*http.ServeMux, error) {
	h := s.handlers()
	mux := http.NewServeMux()
	for _, e := range apitypes.Endpoints {
		fn, ok := h[e.Key()]
		if !ok {
			return nil, fmt.Errorf("no handler for %s", e.Key())
		}
		delete(h, e.Key())
		mux.HandleFunc(e.Key(), fn)
	}
	if len(h) > 0 {
		var extra []string
		for k := range h {
			extra = append(extra, k)
		}
		slices.Sort(extra)
		return nil, fmt.Errorf("handlers for routes that are not in the table: %v", extra)
	}
	return mux, nil
}

// jsonErrors answers what the mux itself refuses (no such route, wrong method) in the error format of the API instead
// of its plain text.
func jsonErrors(mux *http.ServeMux) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, pattern := mux.Handler(r); pattern != "" {
			mux.ServeHTTP(w, r)
			return
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, r)
		if allow := rec.Header().Get("Allow"); allow != "" {
			w.Header().Set("Allow", allow)
		}
		code := apitypes.CodeNotFound
		if rec.Code == http.StatusMethodNotAllowed {
			writeErrorStatus(w, rec.Code, apitypes.CodeInvalid, "method not allowed")
			return
		}
		writeError(w, code, "no such route")
	})
}

// statusRecorder captures the status code for the request log and the audit. Unwrap keeps http.ResponseController
// (flushing) working through the wrapper.
type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	if s.status == 0 {
		s.status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

// slowRequest is how long a read may take before its line is worth reading.
const slowRequest = 2 * time.Second

// logRequests writes a line per request. The reads that went well are most of them (the dashboard follows every server
// every few seconds): they are at DEBUG, so the journal keeps what is worth reading at INFO, a write, a refusal, a failure
// or a slow answer.
func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w}
		next.ServeHTTP(rec, r)
		status := rec.status
		if status == 0 {
			status = http.StatusOK
		}
		took := time.Since(start)
		level := slog.LevelInfo
		if (r.Method == http.MethodGet || r.Method == http.MethodHead) && status < 400 && took < slowRequest {
			level = slog.LevelDebug
		}
		s.log.Log(r.Context(), level, "request",
			"method", r.Method, "path", r.URL.Path, "status", status,
			"duration", took.Round(time.Millisecond).String(),
			"remote", r.RemoteAddr)
	})
}

// acquire reserves a stream slot, answering 429 when none is free.
func (s *Server) acquire(w http.ResponseWriter) (release func(), ok bool) {
	select {
	case s.streams <- struct{}{}:
		return func() { <-s.streams }, true
	default:
		writeErrorStatus(w, http.StatusTooManyRequests, apitypes.CodeBusy, "too many concurrent streams")
		return nil, false
	}
}

// reqCtx bounds an ordinary request.
func reqCtx(r *http.Request) (context.Context, context.CancelFunc) {
	return context.WithTimeout(r.Context(), requestTimeout)
}

// keyedLock serialises the requests that carry the same idempotency key, so that a retry that arrives while the first
// attempt still runs waits for its answer instead of doing the work twice.
type keyedLock struct {
	mu sync.Mutex
	m  map[string]*keyedEntry
}

type keyedEntry struct {
	mu   sync.Mutex
	refs int
}

func (k *keyedLock) lock(key string) (unlock func()) {
	k.mu.Lock()
	if k.m == nil {
		k.m = map[string]*keyedEntry{}
	}
	e := k.m[key]
	if e == nil {
		e = &keyedEntry{}
		k.m[key] = e
	}
	e.refs++
	k.mu.Unlock()
	e.mu.Lock()
	return func() {
		e.mu.Unlock()
		k.mu.Lock()
		if e.refs--; e.refs == 0 {
			delete(k.m, key)
		}
		k.mu.Unlock()
	}
}

// contextWithTimeout bounds a request that is allowed more than the ordinary time.
func contextWithTimeout(r *http.Request, d time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(r.Context(), d)
}
