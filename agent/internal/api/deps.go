package api

import (
	"context"
	"io"
	"log/slog"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/confmgr"
	"github.com/0x2u/keelson/agent/internal/credentials"
	"github.com/0x2u/keelson/agent/internal/databases"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/history"
	"github.com/0x2u/keelson/agent/internal/hostcheck"
	"github.com/0x2u/keelson/agent/internal/imagescan"
	"github.com/0x2u/keelson/agent/internal/imagewatch"
	"github.com/0x2u/keelson/agent/internal/jobs"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/pastlogs"
	"github.com/0x2u/keelson/agent/internal/platformdb"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
	"github.com/0x2u/keelson/agent/internal/traffic"
)

// MinTokenLength is the minimum accepted length of the bearer token and of the deploy secret.
const MinTokenLength = 32

// Deps is everything the API is made of. Token, DeploySecret, Store, Config and Secrets are required; the other parts
// switch their endpoints off when they are nil: an endpoint whose part is missing answers CodeUnavailable. The concrete
// types of the agent's packages satisfy the interfaces, which exist so that tests can replace them.
type Deps struct {
	// Token authenticates reads; DeploySecret signs writes (see Sign). Both are at least MinTokenLength long and differ.
	Token        string
	DeploySecret string
	// Credentials holds Token and DeploySecret and their rotation (POST /v2/server/credentials/rotation). Nil: the two
	// above, which cannot be rotated. When set, they are not read.
	Credentials *credentials.Manager
	// OnRotated is called after a rotation is confirmed, for what else was made of the old credentials.
	OnRotated func()
	// Certificates says when the certificates the agent serves with end, for /v2/info; nil when it serves none.
	Certificates func() *apitypes.CertificateExpiry

	// Version is the agent's release, reported by /v2/info and /v2/metrics.
	Version string
	// Logger defaults to slog.Default().
	Logger *slog.Logger
	// StartedAt is when the agent started; the zero value means "now", at New.
	StartedAt time.Time
	// MaxStreams caps the concurrent log, stats and deployment-event streams; 32 when zero. The server's own event stream
	// counts too.
	MaxStreams int
	// Now is the clock; time.Now when nil. Tests replace it.
	Now func() time.Time
	// Host reads the machine's load, memory and disk; nil reads /proc and statfs.
	Host func(diskPaths ...string) sysinfo.Host
	// HostCheck looks at the machine itself for GET /v2/system/health. Nil: the real machine.
	HostCheck *hostcheck.Checker
	// DataDir is the agent's data directory: its size is part of /v2/system (versions of static and files services).
	DataDir string
	// UpdateUnit is the path unit of the host's updater (keelson-agent-update.path): the agent can update itself, through
	// PUT /v2/server/update, only when that file exists. Empty switches updating off.
	UpdateUnit string
	// Restarts plans the restarts of the machine (*restart.Planner); nil answers CodeUnavailable to a request for one.
	Restarts Restarts

	// RequireClientCert says the listener is configured for mutual TLS (ServerTLSConfig): every request but the redemption
	// of an enrolment code must carry a client certificate the TLS layer verified.
	RequireClientCert bool
	// Enroller enables POST /v2/enroll, the one route that needs neither the certificate nor the token; nil answers it
	// 404. It needs RequireClientCert.
	Enroller Enroller

	Store   *store.Store
	Config  *confmgr.Manager
	Secrets *secrets.Store

	// Engine runs deployments and reads the state of services. Nil makes the agent read-only: ServerInfo.ReadOnly is
	// true and every write is refused with CodeForbidden.
	Engine Engine
	// Docker reads containers: the logs and stats of services, the disk accounting, the engine's identity.
	Docker Docker
	// Jobs schedules and runs jobs (and the backups of databases, which are jobs); Databases backs databases up and
	// restores them; Postgres and MySQL are the shared instances. Nil for none.
	Jobs      Jobs
	Databases Databases
	Postgres  Postgres
	MySQL     MySQL
	// ProxySetup starts the Caddy the agent owns, for POST /v2/server/proxy/enable (*proxy.Setup); nil answers CodeUnavailable.
	ProxySetup ProxySetup
	// Notifier gives the history of notifications and sends the test (*notify.Service); nil for none.
	Notifier Notifier
	// Sites visits the sites of other servers from this one (*sitecheck.Checker); nil answers CodeUnavailable.
	Sites interface {
		Check(ctx context.Context, hosts []string) []apitypes.SiteVisit
	}
	// Builds reports the build queue and holds builds back while the build cache is pruned (*build.Builder); nil when the
	// agent cannot build.
	Builds interface {
		QueueLength() int
		Idle(func()) bool
	}
	// Counters are what each service's containers counted since the agent started (*history.Recorder); nil leaves their
	// metrics out.
	Counters interface {
		Counters(after time.Time) []history.ServiceCounters
	}
	// Traffic says whether the proxy's access log is being read, what it counted since the agent started and who visits a
	// service (*traffic.Recorder); nil reports it as not read.
	Traffic interface {
		Visits(ctx context.Context, ref model.Ref) (*traffic.Visits, error)
		Status() traffic.Status
		Totals() []traffic.HostTotals
	}

	// PastLogs reads the logs of the containers a deployment replaced (*pastlogs.Store); nil answers CodeUnavailable.
	PastLogs PastLogs

	// Images says what is known of the vulnerabilities of the images in use (*imagescan.Scanner); nil answers CodeUnavailable.
	Images Images

	// ImageUpdates says which images in use have an update (*imagewatch.Watcher); nil answers CodeUnavailable.
	ImageUpdates ImageUpdates

	// OnConnectionsChanged is called, after the answer's state is written, when the secret half of a connection was
	// written or deleted: the agent reloads what follows connections (notifications, jobs, the registries).
	OnConnectionsChanged func()
	// ProbeConnection tests a connection, for the types that are probed: the test message is sent through it, or a test object
	// to a bucket. Nil, or a type it does not know, answers ProbeUnsupported.
	ProbeConnection func(ctx context.Context, connection string) apitypes.ConnectionTestResult
	// RemoveVolume deletes a Docker volume by name, and reports whether there was one: what
	// DELETE /v2/projects/{project}?volumes=delete asks. Nil answers CodeUnavailable to that policy ("keep" never needs it).
	RemoveVolume func(ctx context.Context, name string) (removed bool, err error)
	// RemoveNetwork deletes the private network of a deleted project, if it has one; nil leaves it.
	RemoveNetwork func(ctx context.Context, project string) error
	// Clone replaces the data of the database service target with a copy of another's (POST .../clone): it takes the
	// safety backup, then restores; it returns the id of the run that records it. Nil answers CodeUnavailable.
	Clone func(ctx context.Context, target model.Ref, req apitypes.CloneRequest) (runID string, err error)
}

// Engine is the part of *deploy.Engine the API drives.
type Engine interface {
	Deploy(ctx context.Context, ref model.Ref, req deploy.Request) (id string, done <-chan struct{}, err error)
	Cancel(ctx context.Context, id, who string) error
	Approve(ctx context.Context, id, who string) error
	Reject(ctx context.Context, id, who string) error
	Retry(ctx context.Context, id, actor string) (newID string, done <-chan struct{}, err error)
	Rollback(ctx context.Context, ref model.Ref, actor string) (id string, done <-chan struct{}, err error)
	Promote(ctx context.Context, from model.Ref, toEnv, actor string) (id string, done <-chan struct{}, err error)
	StartService(ctx context.Context, ref model.Ref) error
	StopService(ctx context.Context, ref model.Ref) error
	RestartService(ctx context.Context, ref model.Ref) error
	Status(ctx context.Context) ([]deploy.ServiceStatus, error)
	StatusOf(ctx context.Context, ref model.Ref) (deploy.ServiceStatus, error)
	// ImagePlans says what the image update policies do next, and names the services that could have one.
	ImagePlans(ctx context.Context) ([]deploy.ImagePlan, error)
	PutPreview(ctx context.Context, project, template string, pr int, req deploy.Request) (deploy.PreviewResult, error)
	RemovePreview(ctx context.Context, project, template string, pr int) error
	RemoveProject(ctx context.Context, project string) error
	Observed(ctx context.Context) ([]deploy.ObservedContainer, error)
	Adopt(ctx context.Context, container, project, service string) (deploy.AdoptSuggestion, error)
	UnusedImages(ctx context.Context, images []docker.StoredImage) ([]docker.StoredImage, error)
	CleanUp(ctx context.Context, images []docker.StoredImage, ids []string, cache bool) (deploy.Cleaned, error)
	Durations() []deploy.DurationCounts
	AdoptInPlace(ctx context.Context, container string, ref model.Ref) error
	View(ctx context.Context) (*deploy.ProxyView, error)
	ExportVersion(ctx context.Context, ref model.Ref, version string, w io.Writer) error
	ImportVersion(ctx context.Context, ref model.Ref, version string, r io.Reader, sha256sum string) error
}

// Restarts is *restart.Planner.
type Restarts interface {
	View() apitypes.ServerRestart
	Plan(req apitypes.ServerRestartRequest, by string) (apitypes.ServerRestart, error)
	Cancel() (apitypes.ServerRestart, error)
}

// Images is the part of *imagescan.Scanner the API reads.
type Images interface {
	State() imagescan.State
	Report(id string) (imagescan.Report, error)
}

// ImageUpdates is the part of *imagewatch.Watcher the API reads.
type ImageUpdates interface {
	State() imagewatch.State
}

// PastLogs is the part of *pastlogs.Store the API reads.
type PastLogs interface {
	List(ref model.Ref) ([]pastlogs.Log, error)
	Read(ctx context.Context, ref model.Ref, id string, q pastlogs.Query) (l pastlogs.Log, lines []docker.LogLine, matched int, err error)
}

// Docker is the part of the engine client the API needs.
type Docker interface {
	Info(ctx context.Context) (*docker.EngineInfo, error)
	DiskUsage(ctx context.Context) (*docker.DiskUsage, error)
	ListByLabel(ctx context.Context, label string) ([]docker.Container, error)
	ListContainers(ctx context.Context, all bool) ([]docker.Container, error)
	Inspect(ctx context.Context, id string) (*docker.Detail, error)
	Logs(ctx context.Context, id string, opt docker.LogOptions, fn func(docker.LogLine) error) error
	Stats(ctx context.Context, id string, fn func(docker.Stats) error) error
}

// ProxySetup is *proxy.Setup.
type ProxySetup interface {
	State(ctx context.Context, admin string) (proxy.SetupState, error)
	Ensure(ctx context.Context, admin string) (proxy.Ensured, error)
}

// Jobs is *jobs.Scheduler.
type Jobs interface {
	Jobs(ctx context.Context) ([]jobs.Status, error)
	Run(ctx context.Context, ref model.Ref, trigger string) (string, <-chan struct{}, error)
	Runs(ctx context.Context, ref model.Ref, cursor string, limit int) (store.Page[store.JobRun], error)
}

// Databases is *databases.Service.
type Databases interface {
	Backups(ctx context.Context, ref model.Ref) ([]databases.Backup, error)
	Live(ctx context.Context, ref model.Ref) (databases.Live, error)
	Databases(ctx context.Context) ([]databases.View, error)
	Restore(ctx context.Context, req databases.RestoreRequest) (databases.RestoreStarted, error)
	StartRestoreTest(ctx context.Context, req databases.RestoreTestRequest) (store.RestoreTest, error)
	RestoreTests(ctx context.Context, ref model.Ref, limit int) ([]store.RestoreTest, error)
	VerifyKey(ctx context.Context, ref model.Ref, identity, backup string) (databases.KeyCheck, error)
	Explore(ctx context.Context, ref model.Ref) (apitypes.DatabaseOverview, error)
	ExploreRows(ctx context.Context, ref model.Ref, q apitypes.ExploreRowsRequest) (apitypes.ExploreRows, error)
	ServerBackupState() apitypes.ServerBackups
	ServerBackups(ctx context.Context) (apitypes.ServerBackups, error)
	BackupServer(ctx context.Context) (apitypes.ServerBackupRun, error)
	StartRecoveryDrill(identity string) (apitypes.RecoveryDrill, error)
	RecoveryDrill() apitypes.RecoveryDrill
	StoreDashboardBackup(ctx context.Context, p apitypes.DashboardBackupParams, body io.Reader) (apitypes.DashboardBackup, error)
	RestoreServer(ctx context.Context, req apitypes.ServerRestoreRequest, actor string) (out apitypes.ServerRestore, changed []string, err error)
}

// DatabaseServer is *platformdb.Manager, for what every kind of managed database server has.
type DatabaseServer interface {
	Status(ctx context.Context) (platformdb.Status, error)
	StartUpdate(ctx context.Context) error
	RotatePassword(ctx context.Context, ref model.Ref) error
}

// MySQL is *platformdb.Manager, for the part of it that is not PostgreSQL's own.
type MySQL interface {
	DatabaseServer
	Manages(ref model.Ref) bool
}

// Postgres is *platformdb.Manager.
type Postgres interface {
	DatabaseServer
	StartUpgrade(ctx context.Context, to int, tryOnly bool) error
	Revert(ctx context.Context, version int) error
	DropPrevious(ctx context.Context) error
}

// Notifier is *notify.Service.
type Notifier interface {
	Events(limit int) []notify.Record
	Test(ctx context.Context) ([]notify.ChannelResult, error)
	Tell(e notify.Event) []string
}
