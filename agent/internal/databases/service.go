// Package databases backs up and restores the `database` services of the projects a server runs. Every command runs in
// a throwaway container: the official image of the server's major version for PostgreSQL, the agent's own binary for
// SQLite and volumes. The agent only moves files: it encrypts a dump to age public keys, keeps it in a local directory or
// an s3 connection, and decrypts it again only when an operator hands it the secret key for one restore.
//
// A PostgreSQL database is reached in one of two ways. A managed one lives on the platform's PostgreSQL: its host, role and
// password come from the platformdb package (the Managed interface). An external one names its host, database and user in
// the service; its password is the secret `password` of the one `postgres/<name>` connection the service lists in `uses`,
// read at every run through the Connections interface, so a rotated password is used by the next run.
//
// A SQLite database is a file, in a volume of its project or at an absolute path on the server. Its backup is a
// consistent copy (`keelson-agent sqlite-snapshot`, VACUUM INTO) taken in a container that mounts the directory holding
// the file, and its restore test checks a decrypted copy there. A `volume` database is the files of a named volume of the
// project, saved as a tar archive (`keelson-agent volume-snapshot`, package volumesnap).
//
// A restore over a sqlite file or a volume replaces files an application may hold open: the containers that mount them are
// stopped, the files swapped and the containers started again (overwrite.go).
package databases

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/platformdb"
	"github.com/0x2u/keelson/agent/internal/schedule"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
)

const (
	// jobLabel marks the throwaway containers so that leftovers of a crashed agent are removed at the next start,
	// like those of container jobs.
	jobLabel = "keelson.job"
	// toolPrefix starts the names of the containers this package runs.
	toolPrefix = "keelson-db-"
	// probeImage runs the first query against a server whose version is not configured: any client can ask.
	probeImage = "postgres:17-alpine"
	// agentImage runs the agent's own binary (static: any image does) on a sqlite file or a volume. It is the image this
	// package already pulls for PostgreSQL, so a server that backs up both pulls nothing more; the binary is mounted, the
	// image is a shell.
	agentImage = probeImage

	versionCacheTTL = 10 * time.Minute
	liveCacheTTL    = time.Minute
	liveTimeout     = time.Minute
	// restoreTimeout bounds a restore and a restore test: as long as the longest backup a schedule may allow.
	restoreTimeout = 6 * time.Hour
	stagingDir     = "backup-staging"
	// backupsDir is where the backups of a database without a destination go, under the data directory.
	backupsDir = "backups"

	enginePostgres = "postgres"
	engineMySQL    = "mysql"
	engineSQLite   = "sqlite"
	engineVolume   = "volume"
	// TriggerRestore is the Trigger of the job runs a restore records under the database's reference, apart from the
	// "schedule" and "manual" ones of its backups; TriggerClone that of a clone, under the database it overwrites.
	TriggerRestore = "restore"
	TriggerClone   = "clone"
)

// fileEngine says a database of this engine is files the agent reads in a container, not a server it connects to.
func fileEngine(engine string) bool { return engine == engineSQLite || engine == engineVolume }

// s3ResponseHeaderTimeout is how long an S3 store may take to answer once a request has been sent.
const s3ResponseHeaderTimeout = time.Minute

// Errors the API maps to answers.
var (
	ErrUnknownDatabase = errors.New("unknown database")
	ErrRestoreBusy     = errors.New("a restore is already running for this database")
	ErrTestBusy        = errors.New("a restore test is already running for this database")
	ErrBackupBusy      = errors.New("a backup is running for this database: wait for it to end")
	// errBackupRunning is beginBackup saying another backup of the database is under way: the caller waits for it.
	errBackupRunning = errors.New("another backup of this database is under way")
	ErrShuttingDown  = errors.New("the agent is shutting down")
	// ErrEngineNotImplemented answers an operation on a database whose engine does not support it: a volume has no table
	// to browse.
	ErrEngineNotImplemented = errors.New("this operation is not implemented for this database engine")
	// ErrInUse refuses to replace files something the agent does not stop can write to.
	ErrInUse = errors.New("the files are in use")
)

// Failures of what the agent reaches out to. Their text names paths, hosts and what the server printed, so the API
// answers with the kind only and keeps the text in the agent's log.
var (
	ErrSecret      = errors.New("a secret could not be read")
	ErrDestination = errors.New("the backup destination could not be read")
	ErrServer      = errors.New("the database server could not be queried")
)

// classified tags err with kind: errors.Is finds both, and the text is err's own.
type classified struct{ kind, err error }

func classify(kind, err error) error { return classified{kind, err} }

func (c classified) Error() string   { return c.err.Error() }
func (c classified) Unwrap() []error { return []error{c.kind, c.err} }

// RequestError is a restore request that cannot be accepted; nothing was started.
type RequestError struct{ Msg string }

func (e *RequestError) Error() string { return e.Msg }

// Engine is the part of the Docker engine the service needs.
type Engine interface {
	docker.Runner
	ListImages(ctx context.Context, repo string) ([]docker.Image, error)
	Pull(ctx context.Context, repo, ref, auth string, progress func(string)) error
	VolumeExists(ctx context.Context, name string) (bool, error)
	ListContainers(ctx context.Context, all bool) ([]docker.Container, error)
	Inspect(ctx context.Context, id string) (*docker.Detail, error)
	Stop(ctx context.Context, id string, timeoutSec int) error
}

// Services holds the services whose containers a restore stops: the deploy engine implements it.
type Services interface {
	// HoldServices takes the turn of every one of the services, or of none: while they are held, no deployment and no
	// start or stop moves their containers. release gives the turns back and puts the proxy in line with what runs.
	HoldServices(refs []model.Ref) (release func(), err error)
}

// Connections gives the two halves of a connection named "<type>/<name>": the non-secret fields server.yaml holds and
// the secret fields the secret store holds. ok is false when the connection does not exist. Fields are read at every
// use, so a rotated secret is used by the next run.
type Connections interface {
	Fields(name string) (nonSecret map[string]string, secrets map[string]string, ok bool)
}

// Managed resolves how a managed database is reached: the platformdb package implements it.
type Managed interface {
	Access(ref model.Ref) (platformdb.Access, error)
	// Major is the version the server runs: the clients follow it.
	Major() int
}

// ManagedMySQL also makes and drops the databases a restore writes into: in MySQL, the user of a database cannot.
type ManagedMySQL interface {
	Managed
	CreateDatabase(ctx context.Context, ref model.Ref, name string) error
	DropDatabase(ctx context.Context, ref model.Ref, name string) error
}

// Options builds a Service.
type Options struct {
	Store       *store.Store
	Engine      Engine
	Connections Connections
	Managed     Managed
	MySQL       ManagedMySQL
	// Files and Secrets are what a backup of the server itself saves and restores, Version the agent's, which it records.
	Files   ServerFiles
	Secrets SecretFiles
	Version string
	// Emit tells of a backup of the server that failed, and of the first that works again; nil for no one.
	Emit    notify.Emitter
	DataDir string
	Log     *slog.Logger
	// AgentBinary is the path of the keelson-agent executable the containers that read a sqlite file run; empty means the
	// running executable.
	AgentBinary string
}

// Service runs backups and restores. It is safe for concurrent use.
type Service struct {
	eng     Engine
	store   *store.Store
	conns   Connections
	managed Managed
	mysql   ManagedMySQL
	dir     string
	log     *slog.Logger
	now     func() time.Time
	// state is replaced when the configuration is reloaded: read it through current().
	state atomic.Pointer[state]
	// services is set once the deploy engine exists (SetServices); without it nothing is restored over live files.
	services Services
	// newDest builds one destination of a backup section; tests replace it.
	newDest func(model.Destination) (Destination, error)
	// user is the "uid:gid" the throwaway containers run as, so they can write the staging directory.
	user string
	// agentBin is the agent's executable on this server, mounted in the containers that read a sqlite file; empty: the
	// running one, found when first needed.
	agentBin string
	// sweepWait is the wait between attempts to drop the scratch databases of a crashed restore test; tests shorten it.
	sweepWait time.Duration

	// ctx ends when the agent shuts down: every backup and restore runs under it, so the throwaway container of
	// a run is removed before the process exits.
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	mu        sync.Mutex
	majors    map[string]cached[int]
	lives     map[string]cached[Live]
	liveFlies map[string]*liveFlight
	restoring map[model.Ref]bool
	// testing holds the databases a restore test is running for. A test only reads the live database, so a backup may run
	// beside it; a restore over it would change what it counts.
	testing map[model.Ref]bool
	backups map[model.Ref]int
	// reading counts the clones that are copying a database: it is not restored over meanwhile.
	reading map[model.Ref]int
	// rehearsals has the turn of each database that was copied for a rehearsal (Rehearse).
	rehearsals map[model.Ref]chan struct{}
	closed     bool
	// drill is the recovery drill that runs, nil when none does, and lastDrill the last one since the start; imageCheck asks a registry for an image (SetImageCheck).
	drill, lastDrill *apitypes.RecoveryDrill
	imageCheck       func(ctx context.Context, image string) error
	// serverBusy says a backup or a restore of the server itself runs.
	serverBusy bool
	// dashboardAlerted is when the failure to store the copies of a dashboard was last told, by its name.
	dashboardAlerted map[string]time.Time
	serverFiles      ServerFiles
	secretFiles      SecretFiles
	version          string
	emit             notify.Emitter
	// serverState is what is remembered of the backups of the server, read from its file at first use.
	serverMu     sync.Mutex
	serverState  serverState
	serverLoaded bool
	// explorers bounds the reads of the database explorer that run at once: each is a container.
	explorers chan struct{}
}

// state is what the last Reload gave: the database services of this server, in the order they were given, and every
// service, to know which of them mount a volume.
type state struct {
	list   []model.Instance
	byRef  map[model.Ref]model.Instance
	all    []model.Instance
	server *model.Server
}

type cached[T any] struct {
	value T
	at    time.Time
}

// New returns a Service with no database: Reload gives it the services. It removes what a crashed agent left in the
// staging directory: the dump of a database, in the clear, must not outlive its run.
func New(o Options) *Service {
	if o.Log == nil {
		o.Log = slog.Default()
	}
	hc := newHTTPClient(s3ResponseHeaderTimeout)
	// The staging directory is bind-mounted: Docker reads a relative path as a volume name.
	dir, err := filepath.Abs(o.DataDir)
	if err != nil {
		dir = o.DataDir
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &Service{
		serverFiles: o.Files, secretFiles: o.Secrets, version: o.Version, emit: o.Emit,
		eng: o.Engine, store: o.Store, conns: o.Connections, managed: o.Managed, mysql: o.MySQL, dir: dir, log: o.Log, now: time.Now, ctx: ctx, cancel: cancel,
		user: fmt.Sprintf("%d:%d", os.Getuid(), os.Getgid()), agentBin: o.AgentBinary, sweepWait: defaultSweepWait,
		majors: map[string]cached[int]{}, lives: map[string]cached[Live]{}, liveFlies: map[string]*liveFlight{},
		restoring: map[model.Ref]bool{}, testing: map[model.Ref]bool{}, backups: map[model.Ref]int{}, reading: map[model.Ref]int{}, rehearsals: map[model.Ref]chan struct{}{},
		explorers: make(chan struct{}, maxExplorers),
	}
	s.newDest = func(d model.Destination) (Destination, error) { return s.newDestination(d, hc) }
	s.state.Store(&state{byRef: map[model.Ref]model.Instance{}})
	if err := os.RemoveAll(filepath.Join(s.dir, stagingDir)); err != nil {
		s.log.Warn("could not clear the backup staging directory", "err", err)
	}
	return s
}

func (s *Service) current() *state { return s.state.Load() }

// SetServices sets what a restore over live files holds the services with. It is set before anything runs.
func (s *Service) SetServices(services Services) { s.services = services }

// Reload gives the service the services of the server's projects. A backup or a restore in progress finishes with the
// definition it started with.
func (s *Service) Reload(instances []model.Instance, server *model.Server) {
	st := &state{byRef: map[model.Ref]model.Instance{}, all: instances, server: server}
	for _, in := range instances {
		if _, ok := in.Service.Spec.(*model.Database); ok {
			st.list = append(st.list, in)
			st.byRef[in.Ref] = in
		}
	}
	s.state.Store(st)
}

// Shutdown cancels the backups and restores that are running and waits for them to end, up to the timeout. Their
// containers are removed and their runs recorded as failed before it returns true. Nothing new is accepted.
func (s *Service) Shutdown(timeout time.Duration) bool {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	s.cancel()
	done := make(chan struct{})
	go func() { s.wg.Wait(); close(done) }()
	select {
	case <-done:
		return true
	case <-time.After(timeout):
		return false
	}
}

// beginBackup registers a backup of a database. A restore of the same database running now makes it refuse: a
// dump taken while the restore drops and recreates the tables would be half of each.
func (s *Service) beginBackup(ref model.Ref) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.closed:
		return ErrShuttingDown
	case s.restoring[ref] || s.restoringFilesOf(ref):
		return fmt.Errorf("backup of %s refused: %w", ref, ErrRestoreBusy)
	case s.backups[ref] > 0:
		return errBackupRunning
	}
	s.backups[ref]++
	s.wg.Add(1)
	return nil
}

func (s *Service) endBackup(ref model.Ref) {
	s.mu.Lock()
	if s.backups[ref]--; s.backups[ref] <= 0 {
		delete(s.backups, ref)
	}
	s.mu.Unlock()
	s.wg.Done()
}

// resolved is a database service as the runs see it. The service's own keys are filled by database; connect adds how
// the server is reached.
type resolved struct {
	Ref model.Ref
	// Name is what the backups are kept under: "<project>-<service>" in production, "<project>-<service>-<env>" elsewhere
	// (Ref.Base). It is also what throwaway containers are named after.
	Name    string
	Engine  string
	Backups *model.Backups
	spec    *model.Database

	// The rest is set by connect.
	Host     string
	Port     int
	Database string
	User     string
	SSLMode  string
	Version  int
	Network  string
	password secrets.Value
	// mount is what holds the file of a sqlite database, the Docker volume or the directory on the server, and file the
	// file's path under it. A volume database is its mount, with no file.
	mount, file string
}

// database returns the database service of the reference. Nothing is read from the server's secrets yet.
func (s *Service) database(ref model.Ref) (resolved, error) {
	in, ok := s.current().byRef[ref]
	if !ok {
		return resolved{}, ErrUnknownDatabase
	}
	spec := in.Service.Spec.(*model.Database)
	return resolved{Ref: ref, Name: ref.Base(), Engine: spec.Engine, Backups: spec.Backups, spec: spec}, nil
}

// connect resolves how the database server is reached, with its password: a managed database through the postgres
// package, an external one from the service and its postgres connection. It reads the password now, so a rotated one is
// used by the next run. A sqlite or volume database has no server: connect says where its files are. Any other engine
// answers ErrEngineNotImplemented.
func (s *Service) connect(db resolved) (resolved, error) {
	if fileEngine(db.Engine) {
		db.mount, db.file = filesOf(db.Ref, db.spec)
		return db, nil
	}
	if db.Engine != enginePostgres && db.Engine != engineMySQL {
		return db, ErrEngineNotImplemented
	}
	spec := db.spec
	if spec.Managed {
		managed := s.managedOf(db.Engine)
		if managed == nil {
			return db, classify(ErrSecret, fmt.Errorf("%s is managed, and the agent has no managed %s", db.Ref, db.Engine))
		}
		a, err := managed.Access(db.Ref)
		if err != nil {
			return db, classify(ErrSecret, fmt.Errorf("reach the managed database %s: %w", db.Ref, err))
		}
		db.Host, db.Port, db.Network, db.Database, db.User, db.password = a.Host, a.Port, a.Network, a.Database, a.User, a.Password
		db.Version = a.Major
		return db, nil
	}
	db.Host, db.Port, db.Network = spec.Host, spec.PortNumber(), spec.NetworkMode()
	db.Database, db.User, db.SSLMode, db.Version = spec.Database, spec.User, spec.SSLMode, spec.Version
	name := passwordConnection(spec)
	if name == "" {
		return db, nil
	}
	_, secret, ok := s.fields(name)
	if !ok || secret["password"] == "" {
		return db, classify(ErrSecret, fmt.Errorf("read the password of %s: connection %s has no password", db.Ref, name))
	}
	db.password = secrets.NewValue(secret["password"], secrets.Scope{}, time.Time{})
	return db, nil
}

// managedOf is the platform's server for an engine, nil when there is none.
func (s *Service) managedOf(engine string) Managed {
	if engine == engineMySQL {
		if s.mysql == nil {
			return nil
		}
		return s.mysql
	}
	return s.managed
}

// passwordConnection is the postgres connection the service lists in `uses`, "" when it lists none. The connection
// supplies the password only: the host, database and user are the service's own keys.
func passwordConnection(d *model.Database) string {
	for _, u := range d.Uses {
		if typ, _, err := model.SplitConnection(u.Connection); err == nil && typ == "postgres" {
			return u.Connection
		}
	}
	return ""
}

func (s *Service) fields(name string) (nonSecret, secret map[string]string, ok bool) {
	if s.conns == nil {
		return nil, nil, false
	}
	return s.conns.Fields(name)
}

// Busy reports whether a backup or a restore of the database is running now: dropping the database then would cut
// it short.
func (s *Service) Busy(ref model.Ref) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.restoring[ref] || s.testing[ref] || s.backups[ref] > 0 || s.reading[ref] > 0
}

// --- what the API shows ------------------------------------------------------------------------------------

// View describes a database for the API. It has no secret and no path to one.
type View struct {
	model.Ref
	Engine   string `json:"engine"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Database string `json:"database"`
	User     string `json:"user"`
	Version  int    `json:"version"`
	Network  string `json:"network"`
	// HasPassword is true for a managed database and for an external one that lists a postgres connection.
	HasPassword bool `json:"has_password"`
	// Managed is true for a database on a server of the platform, whose host, role and password the agent owns.
	Managed bool        `json:"managed"`
	Shared  bool        `json:"shared"`
	Backup  *BackupView `json:"backup"`
	// Services are the container services that mount the files of a sqlite or volume database: a restore over them stops
	// those that run.
	Services []string `json:"services,omitempty"`
}

// BackupView describes a database's backup section and its latest run.
type BackupView struct {
	Schedule    string     `json:"schedule"`
	Timezone    string     `json:"timezone"`
	Keep        int        `json:"keep"`
	KeepDays    int        `json:"keep_days"`
	Paused      bool       `json:"paused"`
	Destination string     `json:"destination"`
	Recipients  int        `json:"recipients"`
	NextRun     *time.Time `json:"next_run"`
	LastRun     *LastRun   `json:"last_run"`
}

// LastRun is how the latest run of a backup job went.
type LastRun struct {
	ID         string     `json:"id"`
	Status     string     `json:"status"`
	StartedAt  time.Time  `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at"`
	Detail     string     `json:"detail"`
}

// runsOf returns the newest runs of a database that keep accepts, newest first, at most limit of them (0: all).
// Backups and restores share the database's reference in the store: a restore is told by its Trigger.
func (s *Service) runsOf(ctx context.Context, ref model.Ref, limit int, keep func(store.JobRun) bool) ([]store.JobRun, error) {
	var out []store.JobRun
	cursor := ""
	for {
		page, err := s.store.JobRuns(ctx, ref, cursor, 0)
		if err != nil {
			return nil, err
		}
		for _, r := range page.Items {
			if !keep(r) {
				continue
			}
			if out = append(out, r); limit > 0 && len(out) >= limit {
				return out, nil
			}
		}
		if page.Next == "" {
			return out, nil
		}
		cursor = page.Next
	}
}

func isRestoreRun(r store.JobRun) bool {
	return r.Trigger == TriggerRestore || r.Trigger == TriggerClone
}
func isBackupRun(r store.JobRun) bool { return !isRestoreRun(r) }

// Databases lists every database service of the server.
func (s *Service) Databases(ctx context.Context) ([]View, error) {
	st := s.current()
	out := make([]View, 0, len(st.list))
	for _, in := range st.list {
		d := in.Service.Spec.(*model.Database)
		v := View{
			Ref: in.Ref, Engine: d.Engine, Host: d.Host, Port: d.Port, Database: d.Database, User: d.User, Version: d.Version,
			Network: d.Network, Managed: d.Managed, Shared: d.Shared, HasPassword: d.Managed || passwordConnection(d) != "",
		}
		switch {
		case d.Managed:
			kind := platformdb.PostgreSQL
			if d.Engine == engineMySQL {
				kind = platformdb.MySQL
			}
			v.Host, v.Port, v.Network = kind.Container, kind.Port, platformdb.Network
			if managed := s.managedOf(d.Engine); managed != nil {
				v.Version = managed.Major()
			}
			if id, err := platformdb.Identifier(in.Ref); err == nil {
				v.Database, v.User = id, kind.User(id)
			}
		case d.Engine == enginePostgres:
			v.Port, v.Network = d.PortNumber(), d.NetworkMode()
		case fileEngine(d.Engine):
			db := resolved{Ref: in.Ref, Engine: d.Engine}
			db.mount, db.file = filesOf(in.Ref, d)
			for _, ref := range s.mounters(db) {
				v.Services = append(v.Services, ref.Service)
			}
		}
		if b := d.Backups; b != nil {
			tz := b.Timezone
			if tz == "" {
				tz = "UTC"
			}
			bv := &BackupView{
				Schedule: b.Cron(), Timezone: tz, Keep: b.KeepCount(), KeepDays: b.KeepDays, Paused: b.Paused,
				Destination: s.describeDestinations(b), Recipients: len(b.Recipients),
			}
			if sched, err := schedule.Parse(b.Cron(), b.Location()); err == nil && !b.Paused {
				next := sched.Next(s.now()).UTC()
				bv.NextRun = &next
			}
			runs, err := s.runsOf(ctx, in.Ref, 1, isBackupRun)
			if err != nil {
				return nil, err
			}
			if len(runs) > 0 {
				r := runs[0]
				bv.LastRun = &LastRun{ID: r.ID, Status: r.Status, StartedAt: r.StartedAt, FinishedAt: r.FinishedAt, Detail: r.Detail}
			}
			v.Backup = bv
		}
		out = append(out, v)
	}
	return out, nil
}

// Backups lists the backups of a database, newest first, from the destination. A database without a backup
// section has none.
func (s *Service) Backups(ctx context.Context, ref model.Ref) ([]Backup, error) {
	db, err := s.database(ref)
	if err != nil {
		return nil, err
	}
	if db.Backups == nil {
		return []Backup{}, nil
	}
	dests, err := s.newDests(db.Backups)
	if err != nil {
		return nil, err
	}
	// The first destination is the one the operator listed first: the list shows what it holds. Every destination holds
	// every backup (a backup that did not reach all of them failed), so any one tells the same story.
	objects, err := dests[0].dest.List(ctx, db.Name+"/")
	if err != nil {
		return nil, classify(ErrDestination, err)
	}
	return append([]Backup{}, backupsOf(db.Name, objects)...), nil
}

// Restores returns the recent restore runs of a database, newest first.
func (s *Service) Restores(ctx context.Context, ref model.Ref, limit int) ([]store.JobRun, error) {
	if _, err := s.database(ref); err != nil {
		return nil, err
	}
	return s.runsOf(ctx, ref, limit, isRestoreRun)
}

// Live is what the server itself says. For a sqlite database it is the version of SQLite that reads the file, the size of
// the file, and the image the check ran in. For a volume it has no version: the size of its files and their number.
type Live struct {
	ServerVersion string `json:"server_version"`
	SizeBytes     int64  `json:"size_bytes"`
	ClientImage   string `json:"client_image"`
	Files         int    `json:"files,omitempty"`
}

// liveFlight is a probe in progress: everyone who asks for the same server meanwhile waits for its answer.
type liveFlight struct {
	done chan struct{}
	live Live
	err  error
}

// Live asks the server for its version and the size of the database. The answer is kept for a minute, and one
// probe at a time runs per server: concurrent callers (several dashboards loading the page) share it instead of
// each starting a container. The probe runs under the agent's context, not under a caller's, so a caller that goes
// away does not fail the others.
func (s *Service) Live(ctx context.Context, ref model.Ref) (Live, error) {
	db, err := s.database(ref)
	if err != nil {
		return Live{}, err
	}
	if db, err = s.connect(db); err != nil {
		return Live{}, err
	}
	key := connectionKey(db)
	s.mu.Lock()
	if c, ok := s.lives[key]; ok && s.now().Sub(c.at) < liveCacheTTL {
		s.mu.Unlock()
		return c.value, nil
	}
	f, running := s.liveFlies[key]
	if !running {
		if s.closed {
			s.mu.Unlock()
			return Live{}, ErrShuttingDown
		}
		f = &liveFlight{done: make(chan struct{})}
		s.liveFlies[key] = f
		s.wg.Add(1)
		go s.probeLive(db, key, f)
	}
	s.mu.Unlock()

	select {
	case <-f.done:
		return f.live, f.err
	case <-ctx.Done():
		return Live{}, ctx.Err()
	}
}

// probeLive runs the probe of a flight, remembers a good answer and wakes the callers.
func (s *Service) probeLive(db resolved, key string, f *liveFlight) {
	defer s.wg.Done()
	f.live, f.err = s.probe(db, key)
	s.mu.Lock()
	delete(s.liveFlies, key)
	s.mu.Unlock()
	close(f.done)
}

func (s *Service) probe(db resolved, key string) (Live, error) {
	ctx, cancel := context.WithTimeout(s.ctx, liveTimeout)
	defer cancel()
	switch db.Engine {
	case engineSQLite:
		return s.probeSQLite(ctx, db, key)
	case engineVolume:
		return s.probeVolume(ctx, db, key)
	}
	image := probeImage
	if db.Version != 0 {
		image = clientOf(db.Engine, db.Version)
	}
	info, err := s.queryServer(ctx, db, image)
	if err != nil {
		return Live{}, classify(ErrServer, err)
	}
	live := Live{ServerVersion: info.version, SizeBytes: info.sizeBytes, ClientImage: clientOf(db.Engine, info.major)}
	if db.Version != 0 {
		live.ClientImage = image
	}
	s.mu.Lock()
	s.lives[key] = cached[Live]{live, s.now()}
	if db.Version == 0 {
		s.majors[key] = cached[int]{info.major, s.now()}
	}
	s.mu.Unlock()
	return live, nil
}

// --- throwaway containers ----------------------------------------------------------------------------------

func versionImage(major int) string { return fmt.Sprintf("postgres:%d-alpine", major) }

// clientOf is the image of the client of a server.
func clientOf(engine string, major int) string {
	if engine == engineMySQL {
		return platformdb.MySQLImage
	}
	return versionImage(major)
}

// connectionKey names a connection without its secret: it keys what is remembered about a server (or a file or a volume).
func connectionKey(db resolved) string {
	return strings.Join([]string{db.Ref.String(), db.Host, strconv.Itoa(db.Port), db.Database, db.User, db.Network, db.SSLMode, db.mount, db.file}, "|")
}

// conn is the connection arguments of psql, pg_dump and pg_restore.
func conn(db resolved, dbname string) []string {
	return []string{"-h", db.Host, "-p", strconv.Itoa(db.Port), "-U", db.User, "-d", dbname, "--no-password"}
}

// pg runs one command in a throwaway container from image, on the database's network, and returns what it
// printed. A non-zero exit is an error that ends with the last line of the output, which is where PostgreSQL
// says why. binds mount the staging directory. The password is the container's PGPASSWORD for the seconds the
// command runs: it is in no argument and in no file.
func (s *Service) pg(ctx context.Context, db resolved, image string, binds, cmd []string) ([]string, error) {
	return s.throwaway(ctx, db, docker.ContainerSpec{Image: image, Env: pgEnv(db), Cmd: cmd, Binds: binds, NetworkMode: db.Network, User: s.user})
}

// pgEnv is the environment of a PostgreSQL client container: how it connects, and the password.
func pgEnv(db resolved) []string {
	env := []string{"PGCONNECT_TIMEOUT=15"}
	if password := db.password.Reveal(); password != "" {
		env = append(env, "PGPASSWORD="+password)
	}
	if db.SSLMode != "" {
		env = append(env, "PGSSLMODE="+db.SSLMode)
	}
	return env
}

// errorLine is a line of a tool that says why it failed: "pg_restore: error: …", "ERROR:  …", "error: …".
var errorLine = regexp.MustCompile(`(?i)(^|: )error:`)

// throwaway runs spec in a throwaway container named after the database (unless spec names it) and labelled as a job's
// step, and returns what it printed. A non-zero exit is an error that ends with the last line that tells of an error, or with
// the last of all.
func (s *Service) throwaway(ctx context.Context, db resolved, spec docker.ContainerSpec) ([]string, error) {
	var (
		mu    sync.Mutex
		lines []string
		last  string
		// failed is that last says what went wrong: PostgreSQL then prints the statement, which says nothing of why.
		failed bool
	)
	spec.Labels = db.Ref.Labels(model.RoleStep)
	spec.Labels[jobLabel] = "true"
	if spec.Name == "" {
		spec.Name = toolPrefix + db.Name + "-" + store.NewID()
	}
	spec.RestartPolicy = "no"
	spec.StopTimeout = 10
	code, err := docker.RunThrowaway(ctx, s.eng, s.log, spec, func(line string) {
		mu.Lock()
		defer mu.Unlock()
		lines = append(lines, line)
		if t := strings.TrimSpace(line); t != "" && (!failed || errorLine.MatchString(t)) {
			last, failed = t, errorLine.MatchString(t)
		}
	})
	mu.Lock()
	defer mu.Unlock()
	switch {
	case ctx.Err() != nil:
		return lines, ctx.Err()
	case err != nil:
		return lines, err
	case code != 0:
		return lines, fmt.Errorf("%s exited with code %d: %s", spec.Cmd[0], code, last)
	}
	return lines, nil
}

// toolImage is the image a backup of the database runs in: the PostgreSQL client of its version, or for a file or a
// volume the image that runs the agent's own binary.
func (s *Service) toolImage(ctx context.Context, db resolved) (string, error) {
	if fileEngine(db.Engine) {
		return agentImage, nil
	}
	return s.clientImage(ctx, db)
}

// ensureImage pulls image unless the engine already has it. Registries are anonymous: the images are the
// official PostgreSQL ones (a sqlite database uses one of them too).
func (s *Service) ensureImage(ctx context.Context, image string, progress func(string)) error {
	repo, tag, _ := strings.Cut(image, ":")
	if images, err := s.eng.ListImages(ctx, repo); err == nil {
		for _, img := range images {
			for _, t := range img.RepoTags {
				if t == image {
					return nil
				}
			}
		}
	}
	if progress != nil {
		progress("pulling " + image)
	}
	if err := s.eng.Pull(ctx, repo, tag, "", progress); err != nil {
		return fmt.Errorf("pull %s: %w", image, err)
	}
	return nil
}

type serverInfo struct {
	major     int
	version   string
	sizeBytes int64
}

// queryServer asks the server for its version and the size of the database with a client of the given image.
func (s *Service) queryServer(ctx context.Context, db resolved, image string) (serverInfo, error) {
	if db.Engine == engineMySQL {
		return s.queryMySQL(ctx, db)
	}
	if err := s.ensureImage(ctx, image, nil); err != nil {
		return serverInfo{}, err
	}
	const query = `select current_setting('server_version_num') || '|' || current_setting('server_version') || '|' || pg_database_size(current_database())`
	lines, err := s.pg(ctx, db, image, nil, append([]string{"psql"}, append(conn(db, db.Database), "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", query)...))
	if err != nil {
		return serverInfo{}, err
	}
	for i := len(lines) - 1; i >= 0; i-- {
		parts := strings.SplitN(strings.TrimSpace(lines[i]), "|", 3)
		if len(parts) != 3 {
			continue
		}
		num, err1 := strconv.Atoi(parts[0])
		size, err2 := strconv.ParseInt(parts[2], 10, 64)
		if err1 != nil || err2 != nil || num < 100000 {
			continue
		}
		version, _, _ := strings.Cut(parts[1], " ")
		return serverInfo{major: num / 10000, version: version, sizeBytes: size}, nil
	}
	return serverInfo{}, errors.New("the server's answer to the version query could not be read")
}

// clientImage is the image of the client tools for a database: its configured version, or the server's major
// version, found with one query and remembered for ten minutes. A newer pg_dump reads an older server, never the
// reverse, which is why the client follows the server.
func (s *Service) clientImage(ctx context.Context, db resolved) (string, error) {
	if db.Version != 0 || db.Engine == engineMySQL {
		return clientOf(db.Engine, db.Version), nil
	}
	key := connectionKey(db)
	s.mu.Lock()
	c, ok := s.majors[key]
	s.mu.Unlock()
	if ok && s.now().Sub(c.at) < versionCacheTTL {
		return versionImage(c.value), nil
	}
	info, err := s.queryServer(ctx, db, probeImage)
	if err != nil {
		return "", fmt.Errorf("detect the server version: %w", err)
	}
	s.mu.Lock()
	s.majors[key] = cached[int]{info.major, s.now()}
	s.mu.Unlock()
	return versionImage(info.major), nil
}

// stage creates a private directory for one run and returns it with the function that removes it.
func (s *Service) stage() (string, func(), error) {
	dir := filepath.Join(s.dir, stagingDir, store.NewID())
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", nil, fmt.Errorf("create the staging directory: %w", err)
	}
	return dir, func() {
		if err := os.RemoveAll(dir); err != nil {
			s.log.Warn("could not remove a staging directory", "dir", dir, "err", err)
		}
	}, nil
}

// destinations are the places a backup section writes to: its own, or the agent's default directory when it lists none.
func (s *Service) destinations(b *model.Backups) []model.Destination {
	if len(b.Destinations) == 0 {
		return []model.Destination{{Local: filepath.Join(s.dir, backupsDir)}}
	}
	return b.Destinations
}

// describe names a destination without anything secret: "local:/dir" or the connection's name.
func describe(d model.Destination) string {
	if d.Local != "" {
		return "local:" + d.Local
	}
	return d.Connection
}

// describeDestinations names every destination, joined by ", ".
func (s *Service) describeDestinations(b *model.Backups) string {
	all := s.destinations(b)
	names := make([]string, len(all))
	for i, d := range all {
		names[i] = describe(d)
	}
	return strings.Join(names, ", ")
}

// newDests builds every destination of a backup section, in the order they are listed.
func (s *Service) newDests(b *model.Backups) ([]namedDest, error) {
	all := s.destinations(b)
	out := make([]namedDest, 0, len(all))
	for _, d := range all {
		dest, err := s.newDest(d)
		if err != nil {
			return nil, err
		}
		out = append(out, namedDest{dest: dest, name: describe(d)})
	}
	return out, nil
}
