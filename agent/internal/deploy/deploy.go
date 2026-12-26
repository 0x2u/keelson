// Package deploy puts versions of services into service. One Engine drives every deployment of every kind of service
// through the same steps (source, before_build, build, scan, before_activate, activate, verify, after_activate, live), records
// them in the store, computes their status, and leaves what differs between kinds to an Activator.
//
// A deployment never changes what serves before its version is on this server and its inputs are read, so the common
// failures (an unknown tag, bad credentials, a missing variable) leave the running version untouched. Anything that
// replaces a version keeps the old one until the new one has proved itself, and puts it back otherwise.
package deploy

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/steps"
	"github.com/0x2u/keelson/agent/internal/store"
)

// Errors returned synchronously when a deployment cannot be started.
var (
	// ErrUnknownService: no instance of that reference runs on this server.
	ErrUnknownService = errors.New("unknown service")
	// ErrInvalidTarget: the request does not name exactly one acceptable version.
	ErrInvalidTarget = errors.New("invalid deployment target")
	// ErrBusy: what was asked cannot be done while a deployment of the same service runs.
	ErrBusy = errors.New("a deployment is already running for this service")
	// ErrQueueFull: too many deployments of the service already wait for their turn.
	ErrQueueFull = errors.New("too many deployments are waiting for this service")
	// ErrNoRollbackTarget: no earlier successful deployment can be put back.
	ErrNoRollbackTarget = errors.New("no previous successful deployment to roll back to")
	// ErrNoVersion: that version of the service was neither built nor received on this server.
	ErrNoVersion = errors.New("no such version was built or received here")
	// ErrNoBuild: the service has no build block, or this agent cannot build.
	ErrNoBuild = errors.New("the service has no build block or this agent cannot build")
	// ErrBuildOnly: this server only builds the service (another server runs it, `build.on` names this one): only a
	// commit can be deployed here, and the deployment ends when the image is built. Nothing else is done to the service.
	ErrBuildOnly = errors.New("this server only builds this service")
	// ErrBuiltElsewhere: the service says another server builds it (`build.on`), so this one does not build its commits:
	// the builder builds, the image is handed over, and then a version is deployed here.
	ErrBuiltElsewhere = errors.New("this service is built on another server")
	// ErrShuttingDown: the agent is stopping and starts nothing new.
	ErrShuttingDown = errors.New("the agent is shutting down")
	// ErrNotPending: the deployment is not waiting for anything any more.
	ErrNotPending = errors.New("the deployment is not pending")
	// ErrNotFinished: only a deployment that ended can be retried.
	ErrNotFinished = errors.New("the deployment has not ended")
	// ErrNoKind: no activator is registered for the kind of the service.
	ErrNoKind = errors.New("this agent cannot deploy that kind of service")
	// ErrNotManaged: the container exists but was not made by keelson.
	ErrNotManaged = errors.New("the container is not managed by keelson")
	// ErrNotControllable: the kind of service has nothing to start, stop or restart.
	ErrNotControllable = errors.New("this kind of service cannot be started or stopped")
)

// StoppedError is returned when a service the file stops (enabled: false) is asked to deploy or to start: it stays
// stopped until the file says otherwise.
type StoppedError struct{ Ref model.Ref }

func (e *StoppedError) Error() string {
	return fmt.Sprintf("%s is stopped (enabled: false): start it in its file first", e.Ref)
}

// Triggers the engine itself records.
const (
	TriggerRollback  = "rollback"
	TriggerPromotion = "promotion"
	TriggerPreview   = "preview"
	TriggerRetry     = "retry"
	// TriggerImageUpdate: the agent took a newer image of the registry, as the service's on.image_update says.
	TriggerImageUpdate = "image_update"
)

// Docker is the part of the container engine the deployments need.
type Docker interface {
	Inspect(ctx context.Context, id string) (*docker.Detail, error)
	ImageRepoDigests(ctx context.Context, id string) ([]string, error)
	// ImageID is the engine's own identifier of an image: the one a container names its image by.
	ImageID(ctx context.Context, ref string) (string, error)
	// ImageEnv is the environment the image sets: adoption leaves those variables out of the service it suggests.
	ImageEnv(ctx context.Context, id string) ([]string, error)
	ListByLabel(ctx context.Context, label string) ([]docker.Container, error)
	// ListContainers lists the running containers, or every container when all is set: the observed ones are found
	// through it.
	ListContainers(ctx context.Context, all bool) ([]docker.Container, error)
	Pull(ctx context.Context, repo, ref, auth string, progress func(string)) error
	Create(ctx context.Context, spec docker.ContainerSpec) (string, error)
	Start(ctx context.Context, id string) error
	Stop(ctx context.Context, id string, timeoutSec int) error
	Rename(ctx context.Context, id, newName string) error
	Remove(ctx context.Context, id string) error
	// RemoveThrowaway removes a container made to run once (a step) with its anonymous volumes.
	RemoveThrowaway(ctx context.Context, id string) error
	Wait(ctx context.Context, id string) (int, error)
	// Exec runs a command in a running container and returns its exit code with the end of its output.
	Exec(ctx context.Context, id string, cmd []string) (exitCode int, output string, err error)
	Logs(ctx context.Context, id string, opt docker.LogOptions, fn func(docker.LogLine) error) error
	ListImages(ctx context.Context, repo string) ([]docker.Image, error)
	// ListDanglingImages lists the untagged images nothing builds on: the stages a multi-stage build leaves behind.
	ListDanglingImages(ctx context.Context) ([]docker.Image, error)
	RemoveImage(ctx context.Context, ref string) error
	// PruneBuildCache removes unused build cache beyond keep bytes (zero: all of it) and returns the bytes freed.
	PruneBuildCache(ctx context.Context, keep int64) (int64, error)
	// Info says which platform the engine runs images for: an imported image must be for it.
	Info(ctx context.Context) (*docker.EngineInfo, error)
	// SaveImage and LoadImage move an image between servers as a tar archive (docker save, docker load).
	SaveImage(ctx context.Context, ref string) (io.ReadCloser, error)
	LoadImage(ctx context.Context, archive io.Reader) error
	// EnsureNetwork creates a bridge network unless it exists.
	EnsureNetwork(ctx context.Context, name string, labels map[string]string) (created bool, err error)
}

// Builder is the shared build queue: the deployments of the engine and the steps that build take their turn in it.
type Builder interface {
	// Acquire waits for a build slot (build.ErrBuildQueueFull when too many wait, the context's error when it ends
	// first). The release function gives the slot back and is safe to call twice.
	Acquire(ctx context.Context) (release func(), err error)
	Validate(req build.Request) error
	Build(ctx context.Context, req build.Request, emit build.Emit) (ref string, err error)
}

// Workspaces makes the directories the source of a deployment is read into.
type Workspaces interface {
	// Create makes the workspace id from a source and returns its directory.
	Create(ctx context.Context, id string, src steps.WorkspaceSource) (dir string, err error)
	Remove(id string) error
}

// Registries gives the credentials of the registries the agent pulls private images from.
type Registries interface {
	// Credentials returns the login for a registry host ("ghcr.io", "docker.io"), ok false when there is none: the pull
	// is then anonymous.
	Credentials(host string) (username, password string, ok bool, err error)
}

// Databases builds the connection URL of a database service of the project, for `uses: [{database: ...}]`.
type Databases interface {
	// URL is the URL a service receives for the database service ref, by the address that answers on the network of the
	// host when onHost is set; an error says why none can be given (the database is not provisioned yet), and blocks the
	// deployment.
	URL(ref model.Ref, onHost bool) (string, error)
	// Network is the Docker network a container reaches the database service ref on, "" when it is reached by address.
	Network(ref model.Ref) string
	// Attach puts the servers of managed databases on a network, where containers then reach them by the host of their URL.
	Attach(ctx context.Context, network string, refs []model.Ref) error
	// Rehearse copies a database beside it, on the same server and for the same role, and returns the name of the copy with
	// what drops it. An empty name means there is no room for one, which out was told.
	Rehearse(ctx context.Context, ref model.Ref, out func(string)) (name string, drop func() error, err error)
}

// Options are what an Engine is made of. Docker, Store, Secrets and Steps are required; the others switch a feature
// off when they are nil.
type Options struct {
	Docker  Docker
	Store   *store.Store
	Secrets *secrets.Store
	// Steps runs the steps of a recipe. It gets only what one step may see.
	Steps steps.Runner
	// Proxy applies the routes; nil when the server has no proxy. SetProxy changes it while the engine runs.
	Proxy proxy.Driver
	// Builder and Workspaces enable the builds from source and the steps that need a workspace.
	Builder    Builder
	Workspaces Workspaces
	Registries Registries
	Databases  Databases
	// Scanner finds the known vulnerabilities of an image, for the services that refuse some (run.vulnerabilities).
	Scanner ImageScanner
	Emitter notify.Emitter
	// PastLogs keeps the log of a container the engine removes; nil: it goes with the container.
	PastLogs PastLogs
	// DataDir is the agent's data directory: the versions of static sites and files live under it.
	DataDir string
	Log     *slog.Logger
	// Server is the name of the server in the events it emits.
	Server string
}

// Request asks for one deployment of one service of one environment. Version, Tag, Digest and SHA are alternatives: at
// most one is set. With none, a container deploys the tag its image names in the file.
type Request struct {
	// Version is a complete version of the kind of service (an image reference for a container): what a rollback, a
	// promotion and a retry ask for.
	Version string `json:"version,omitempty"`
	// Tag and Digest select the image of a container.
	Tag    string `json:"tag,omitempty"`
	Digest string `json:"digest,omitempty"`
	// SHA is a commit to build (from Source, or from the project's source directory).
	SHA string `json:"sha,omitempty"`
	// Source says where the code of SHA is downloaded from. Its token lives in memory only.
	Source build.Source `json:"-"`

	Trigger string `json:"trigger,omitempty"`
	Actor   string `json:"actor,omitempty"`
	// ChangeID groups the deployments one change (a commit) caused.
	ChangeID string `json:"change_id,omitempty"`
	Branch   string `json:"branch,omitempty"`
	// CommittedAt is when the code was committed, for the lead time of a change. The caller knows it; the agent only
	// records it.
	CommittedAt *time.Time `json:"committed_at,omitempty"`
}

// queued is a deployment asked and not ended: what it was asked, and what that resolved to.
type queued struct {
	req Request
	res Resolution
}

// Engine runs deployments. It is safe for concurrent use. At most one deployment runs per service of an environment;
// the others wait for their turn.
type Engine struct {
	o   Options
	eng Docker
	st  *store.Store
	log *slog.Logger
	now func() time.Time

	// cfg is replaced when the configuration is reloaded: read it through config().
	cfg atomic.Pointer[model.Config]
	// activators are the kinds this engine can deploy.
	activators map[string]Activator
	// images is what the image update policies go by (image_update.go).
	images imageUpdates
	// visitors is what the access log says of the services (visitors.go); nil without it.
	visitors atomic.Pointer[Visitors]

	// PollEvery is how often a container's health is looked at.
	PollEvery time.Duration
	// soakEvery is how often the new version is looked at during the soak: each round requests every verify path.
	soakEvery time.Duration
	http      *http.Client // health and verify requests
	prom      *http.Client // Prometheus queries of an analysis (the per-query timeout is the context's)

	// base ends when the agent shuts down: what it bounds (builds, background settling) is cancelled with it.
	base       context.Context
	baseCancel context.CancelFunc
	stopping   atomic.Bool

	mu sync.Mutex
	// slots holds, per service of an environment, the deployment that runs and those waiting for it.
	slots map[model.Ref]*slot
	// running holds what cancels a running deployment.
	running map[string]context.CancelFunc
	// cancelled are the running deployments somebody asked to cancel.
	cancelled map[string]bool
	// waiters are closed when a deployment reaches its final status.
	waiters map[string]chan struct{}
	// requests keep what is only in memory: the request of a deployment that has not ended, with its source (and its
	// token) when it builds.
	requests map[string]queued
	// swapping counts the open swap windows per service (see BeginSwap); guarded by mu.
	swapping map[model.Ref]int
	// busy counts the other operations that hold a service (a start or a restart, a removal).
	busy map[model.Ref]bool
	wg   sync.WaitGroup

	px        proxyState
	durations durations
	// dbs is what a deployment of a database service creates the database with (see SetDatabaseEnsurer).
	dbs *databaseEnsurer

	// leftoversMu serializes the record of the images each service's latest build left (build_leftovers.go); leftovers is
	// that record when there is no data directory to keep it in.
	leftoversMu sync.Mutex
	leftovers   map[string][]string
}

// New returns an Engine for the given configuration.
func New(o Options, cfg *model.Config) *Engine {
	if o.Log == nil {
		o.Log = slog.Default()
	}
	probe := &http.Client{
		Timeout: probeTimeout,
		// A redirect is an answer, not a failure to follow.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	e := &Engine{
		o: o, eng: o.Docker, st: o.Store, log: o.Log, now: time.Now,
		PollEvery: time.Second, soakEvery: 3 * time.Second, http: probe, prom: &http.Client{},
		slots: map[model.Ref]*slot{}, running: map[string]context.CancelFunc{}, cancelled: map[string]bool{},
		waiters: map[string]chan struct{}{}, requests: map[string]queued{}, swapping: map[model.Ref]int{}, busy: map[model.Ref]bool{},
	}
	e.base, e.baseCancel = context.WithCancel(context.Background())
	e.cfg.Store(cfg)
	if o.Proxy != nil {
		e.px.driver.Store(&driverBox{Driver: o.Proxy})
	}
	e.activators = map[string]Activator{}
	e.Register(newContainerActivator(e))
	e.registerKinds()
	return e
}

// Register adds the activator of a kind of service, replacing the one it has.
func (e *Engine) Register(a Activator) { e.activators[a.Kind()] = a }

// config is the configuration in force. A deployment reads it once and works on its copy of the instance, so a reload
// in the middle of one does not change what it is doing.
func (e *Engine) config() *model.Config { return e.cfg.Load() }

// Config returns the configuration the engine works with.
func (e *Engine) Config() *model.Config { return e.config() }

// serverName is the name of this server, for events.
func (e *Engine) serverName() string {
	if e.o.Server != "" {
		return e.o.Server
	}
	if srv := e.config().Server; srv != nil {
		return srv.Name
	}
	return ""
}

// BeginShutdown makes the engine refuse new deployments, and cancels the builds and the settling in the background.
func (e *Engine) BeginShutdown() {
	e.stopping.Store(true)
	e.baseCancel()
}

// Wait blocks until no deployment is in flight or waiting for its turn, or the timeout elapses, and reports whether
// all finished.
func (e *Engine) Wait(timeout time.Duration) bool {
	done := make(chan struct{})
	go func() {
		e.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return true
	case <-time.After(timeout):
		return false
	}
}

// Await blocks until the deployment has reached its final status, and returns it. A deployment that waits for an
// approval is waited for too: the context bounds the wait.
func (e *Engine) Await(ctx context.Context, id string) (store.Deployment, error) {
	e.mu.Lock()
	ch, ok := e.waiters[id]
	e.mu.Unlock()
	if ok {
		select {
		case <-ch:
		case <-ctx.Done():
			return store.Deployment{}, ctx.Err()
		}
	}
	return e.st.GetDeployment(ctx, id)
}

// done returns the channel that closes when the deployment id ends.
func (e *Engine) done(id string) <-chan struct{} {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.waiters[id]
}

// splitImage splits "repo", "repo:tag" or "repo@sha256:..." into the repository and the tag or digest ("" for none).
// A colon is a tag only after the last slash: "localhost:5000/app" has none.
func splitImage(ref string) (repo, tagOrDigest string) {
	// "repository:tag@sha256:…" is the repository at that digest: the tag only says what is followed.
	if name, digest, ok := strings.Cut(ref, "@"); ok {
		repo, _ = splitImage(name)
		return repo, digest
	}
	slash := strings.LastIndex(ref, "/")
	if i := strings.LastIndex(ref, ":"); i > slash {
		return ref[:i], ref[i+1:]
	}
	return ref, ""
}

// imageTag is the tag a reference names, "" when it has none ("repository@sha256:…" says an image and no tag).
func imageTag(ref string) string {
	name, _, _ := strings.Cut(ref, "@")
	if i := strings.LastIndex(name, ":"); i > strings.LastIndex(name, "/") {
		return name[i+1:]
	}
	return ""
}

// registryHost is the registry an image is pulled from.
func registryHost(image string) string {
	first, _, found := strings.Cut(image, "/")
	if found && (strings.ContainsAny(first, ".:") || first == "localhost") {
		return first
	}
	return "docker.io"
}

// registryAuth returns the X-Registry-Auth value for the image's registry, or "" when no credentials are known for it.
func (e *Engine) registryAuth(image string) (string, error) {
	if e.o.Registries == nil {
		return "", nil
	}
	host := registryHost(image)
	user, pass, ok, err := e.o.Registries.Credentials(host)
	if err != nil {
		return "", fmt.Errorf("read the registry credentials of %s: %w", host, err)
	}
	if !ok {
		return "", nil
	}
	return docker.RegistryAuth(host, user, pass), nil
}
