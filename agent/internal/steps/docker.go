package steps

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"sort"
	"sync/atomic"
	"time"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// Limits of a step when it says nothing: the longest it may be given is model.MaxStepTimeout.
const (
	defaultTimeout = 10 * time.Minute
	defaultMemory  = 2 << 30
	defaultCPUs    = 2.0
)

// Engine is the part of the Docker engine the steps need.
type Engine interface {
	docker.Runner
	Pull(ctx context.Context, repo, ref, auth string, progress func(string)) error
	RemoveImage(ctx context.Context, ref string) error
}

// Builder builds the image of a `run` step that says `image: {build: Dockerfile}`. It is the one the deployment engine
// builds with: a step takes its turn in the same queue.
type Builder interface {
	Acquire(ctx context.Context) (release func(), err error)
	QueueLength() int
	BuildDir(ctx context.Context, req build.DirRequest, emit build.Emit) error
}

// Registries gives the credentials of the registry a repository lives on, in the form of the X-Registry-Auth header; empty
// for a public one.
type Registries interface {
	Auth(ctx context.Context, repo string) (string, error)
}

// Backuper takes the backup of a `backup` step: the databases service, which also runs the scheduled backups.
type Backuper interface {
	// BackupBeforeDeploy backs up the database service db, apart from the scheduled backups, and reuses one taken a moment
	// ago.
	BackupBeforeDeploy(ctx context.Context, db model.Ref, out func(line string)) error
}

// Deps are what a DockerRunner needs. Only Engine is required: without Builder a step that builds an image fails, without
// Backups a backup step fails, without Registries every pull is anonymous.
type Deps struct {
	Engine     Engine
	Builder    Builder
	Registries Registries
	Backups    Backuper
	Log        *slog.Logger
	// UID and GID are what the containers of steps with a workspace run as, so that what they write into the workspace is
	// the agent's. Default: the agent's own.
	UID, GID int
	// HTTP makes the calls of `http` steps. Default: a client that ignores the proxy settings of the environment.
	HTTP *http.Client
}

// DockerRunner is the Runner of a server: run steps in throwaway containers, host steps through hostexec, http and backup
// steps.
type DockerRunner struct {
	eng     Engine
	builder Builder
	regs    Registries
	backups Backuper
	log     *slog.Logger
	user    string
	http    *http.Client
	// seq numbers the containers of the steps of this process, so that two never share a name.
	seq atomic.Uint64
}

// New returns a DockerRunner.
func New(d Deps) *DockerRunner {
	r := &DockerRunner{eng: d.Engine, builder: d.Builder, regs: d.Registries, backups: d.Backups, log: d.Log, http: d.HTTP}
	if r.log == nil {
		r.log = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	if r.http == nil {
		tr := http.DefaultTransport.(*http.Transport).Clone()
		tr.Proxy = nil
		r.http = &http.Client{Transport: tr}
	}
	uid, gid := d.UID, d.GID
	if uid == 0 && gid == 0 {
		uid, gid = os.Getuid(), os.Getgid()
	}
	r.user = fmt.Sprintf("%d:%d", uid, gid)
	return r
}

// Run runs the step. It tries it Step.Retry.Attempts times in all (once without a retry policy), waiting Retry.Backoff
// between two tries; only a failure is tried again, never a cancellation. Each try is bounded by Step.Timeout (default
// 10 minutes, at most an hour). The output goes to out line by line with every value of req.Env removed, and the first
// 2000 lines only; the error is scrubbed the same way.
func (r *DockerRunner) Run(ctx context.Context, req Request, out io.Writer) error {
	scrub := newScrubber(req.Env)
	o := &output{w: out, scrub: scrub}
	defer o.finish()

	attempts, backoff := 1, time.Duration(0)
	if rt := req.Step.Retry; rt != nil && rt.Attempts > 1 {
		attempts = rt.Attempts
		if rt.Backoff != nil {
			backoff = rt.Backoff.Std()
		}
	}
	var err error
	for n := 1; ; n++ {
		if err = r.attempt(ctx, req, o); err == nil {
			return nil
		}
		if ctx.Err() != nil || n >= attempts {
			break
		}
		o.note("attempt %d of %d failed: %s; trying again in %s", n, attempts, scrub.clean(err.Error()), model.FormatDuration(backoff))
		select {
		case <-ctx.Done():
		case <-time.After(backoff):
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return scrub.err(err)
}

// attempt is one try, with the step's timeout. A cancellation of ctx is reported as it is, a timeout as a failure.
func (r *DockerRunner) attempt(ctx context.Context, req Request, o *output) error {
	timeout := timeoutOf(req.Step)
	actx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	err := r.dispatch(actx, req, o)
	switch {
	case err == nil:
		return nil
	case ctx.Err() != nil:
		return ctx.Err()
	case errors.Is(actx.Err(), context.DeadlineExceeded):
		return fmt.Errorf("timed out after %s", model.FormatDuration(timeout))
	}
	return err
}

func (r *DockerRunner) dispatch(ctx context.Context, req Request, o *output) error {
	a := req.Step.Action
	switch {
	case a.Run != nil:
		return r.runContainer(ctx, req, o)
	case len(a.Host) > 0:
		return r.runHost(ctx, req, o)
	case a.HTTP != nil:
		return r.callHTTP(ctx, req, o)
	case a.Backup != "":
		return r.backup(ctx, req, o)
	}
	return errors.New("the step has no action: it needs run, host, http or backup")
}

func (r *DockerRunner) backup(ctx context.Context, req Request, o *output) error {
	if r.backups == nil {
		return errors.New("this agent has no database service to take a backup with")
	}
	db := model.Ref{Project: req.Ref.Project, Service: req.Step.Backup, Env: req.Ref.Env}
	o.note("backing up %s", db.Service)
	return r.backups.BackupBeforeDeploy(ctx, db, o.line)
}

// timeoutOf is the time one try of the step may take.
func timeoutOf(st model.Step) time.Duration {
	if st.Timeout == nil || st.Timeout.Std() <= 0 {
		return defaultTimeout
	}
	return min(st.Timeout.Std(), model.MaxStepTimeout)
}

func memoryOf(st model.Step) int64 {
	if st.Memory == nil || st.Memory.Bytes() <= 0 {
		return defaultMemory
	}
	return st.Memory.Bytes()
}

func cpusOf(st model.Step) float64 {
	if st.CPUs == nil || *st.CPUs <= 0 {
		return defaultCPUs
	}
	return *st.CPUs
}

// identity is what every run and host step is told about where it runs.
func identity(req Request) map[string]string {
	return map[string]string{
		"KEELSON_PROJECT":    req.Ref.Project,
		"KEELSON_SERVICE":    req.Ref.Service,
		"KEELSON_ENV":        req.Ref.Env,
		"KEELSON_DEPLOYMENT": req.Deployment,
		"KEELSON_VERSION":    req.Version,
		"KEELSON_STEP":       req.Step.Name,
	}
}

// environ merges the layers, the last one winning, as NAME=value lines in a stable order.
func environ(layers ...map[string]string) []string {
	merged := map[string]string{}
	for _, l := range layers {
		for k, v := range l {
			merged[k] = v
		}
	}
	keys := make([]string, 0, len(merged))
	for k := range merged {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]string, len(keys))
	for i, k := range keys {
		out[i] = k + "=" + merged[k]
	}
	return out
}
