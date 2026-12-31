package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/0x2u/keelson/agent/internal/api"
	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/confmgr"
	"github.com/0x2u/keelson/agent/internal/databases"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/docker"
	statshistory "github.com/0x2u/keelson/agent/internal/history"
	"github.com/0x2u/keelson/agent/internal/hostcheck"
	"github.com/0x2u/keelson/agent/internal/imagescan"
	"github.com/0x2u/keelson/agent/internal/imagewatch"
	"github.com/0x2u/keelson/agent/internal/jobs"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/pastlogs"
	"github.com/0x2u/keelson/agent/internal/platformdb"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/restart"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/sitecheck"
	"github.com/0x2u/keelson/agent/internal/steps"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
	"github.com/0x2u/keelson/agent/internal/traffic"
)

const (
	// configPollEvery is how often the configuration files are checked for edits made by hand.
	configPollEvery = 5 * time.Second
	// databaseReconcileEvery is how often a managed database server is checked and, when it is down, brought back.
	databaseReconcileEvery = 30 * time.Second
	// reconcileEvery is how often the engine puts the proxy back in line with the containers (Docker may give a restarted
	// container another random host port) and keeps stopped services stopped.
	reconcileEvery = 10 * time.Second
	// pruneEvery is how often the store deletes what is past the retention policy.
	pruneEvery = time.Hour
)

// stack is everything an agent runs besides its HTTP API: the engine that deploys, the jobs, the databases, the
// notifications and the configuration manager that keeps them all in step. `run` puts the API on a listener and on the
// dashboard's relay, `connect` on the relay alone; the parts are the same.
type stack struct {
	log *slog.Logger
	cfg stackConfig

	st       *store.Store
	sec      *secrets.Store
	mgr      *confmgr.Manager
	admin    *docker.Admin
	builder  *build.Builder
	engine   *deploy.Engine
	sched    *jobs.Scheduler
	dbs      *databases.Service
	pg       *platformdb.Manager
	mysql    *platformdb.Manager
	notifier *notify.Service
	traffic  *traffic.Recorder
	pastLogs *pastlogs.Store
	// recorder samples the containers and counts what they did; hostCheck looks at the machine and its packages.
	recorder  *statshistory.Recorder
	hostCheck *hostcheck.Checker
	images    *imagescan.Scanner
	updates   *imagewatch.Watcher
	restarts  *restart.Planner
	conns     connections

	// hasProxy says the engine drives a proxy: the platform.proxy section is in the server file in force. A change of the
	// file that adds or removes the section changes it (see stackCommit).
	hasProxy atomic.Bool
	// proxySetup starts the Caddy container the agent owns, for the API's "enable the proxy".
	proxySetup *proxy.Setup
	// release gives back the lock on the data directory and closes the store.
	release func()
	// bg counts the background loops (reconciler, scheduler, recorder...), which end with the stack's context: close
	// cancels it and waits for them, so that none of them writes into the data directory once the state is released.
	bg   sync.WaitGroup
	stop context.CancelFunc
}

// background runs f, a loop that ends with the stack's context, as one of the stack's background loops.
func (s *stack) background(f func()) {
	s.bg.Add(1)
	go func() {
		defer s.bg.Done()
		f()
	}()
}

type stackConfig struct {
	// socket is the Docker engine's unix socket; configDir holds server.yaml and projects.d; dataDir is the agent's own
	// directory (database, secrets, versions, workspaces).
	socket, configDir, dataDir string
	// secret is the deploy secret: the key the fingerprints of the connections are derived from.
	secret  string
	version string
	// restartUnit is the path unit that restarts the machine; empty when the agent cannot ask for it.
	restartUnit string
	log         *slog.Logger
}

// engineSource is the notifier's view of the engine, which is made after the notifier (the engine emits through it).
type engineSource struct{ eng atomic.Pointer[deploy.Engine] }

func (s *engineSource) Observe(ctx context.Context) ([]notify.ServiceState, error) {
	if e := s.eng.Load(); e != nil {
		return e.Observe(ctx)
	}
	return nil, nil
}

// startStack opens the agent's state, starts its background work (it ends with ctx) and returns what the API serves. It
// takes an exclusive lock on the data directory: two agents on one directory would not see each other's deployments, and
// the second one would mistake the first one's live deployments for interrupted ones.
func startStack(ctx context.Context, c stackConfig) (s *stack, err error) {
	// Paths of the data directory reach the proxy (the roots of the sites it serves) and the engine (bind mounts), which do
	// not share the agent's working directory: they are written absolute.
	if c.dataDir, err = filepath.Abs(c.dataDir); err != nil {
		return nil, err
	}
	s = &stack{log: c.log, cfg: c}
	ctx, s.stop = context.WithCancel(ctx)
	// Every failure below returns a nil stack, which would leave the caller nothing to close: it is closed here.
	defer func() {
		if err != nil {
			s.close()
			s = nil
		}
	}()
	if s.release, err = openState(c.dataDir, s); err != nil {
		return s, err
	}
	if s.sec, err = secrets.Open(c.dataDir, []byte(c.secret)); err != nil {
		return s, fmt.Errorf("open the secrets: %w", err)
	}
	// The configuration must load and pass the checks: the agent has nothing to run otherwise. The manager is opened first
	// because it is what the other parts read the configuration from; its applier only works once they exist.
	if s.mgr, err = confmgr.Open(c.configDir, s.st, c.log, stackApplier{s}); err != nil {
		return s, fmt.Errorf("configuration %s: %w", c.configDir, err)
	}
	cfg := s.mgr.Current()
	s.conns = connections{cfg: s.mgr.Current, sec: s.sec}
	regs := registries{cfg: s.mgr.Current, sec: s.sec}

	s.admin = docker.NewAdmin(c.socket)
	var driver proxy.Driver
	if hasProxy(cfg) {
		driver = proxy.New()
		s.hasProxy.Store(true)
	}
	s.proxySetup = proxy.NewSetup(s.admin, proxy.SetupOptions{DataDir: c.dataDir, Log: c.log})
	parallel, queue := cfg.Server.BuildQueue()
	// Builds run on this server's own engine: the shared queue serves the deployments that build and the steps that do.
	s.builder = build.NewBuilder(s.admin, parallel, queue)
	s.builder.UsePlatformEngine(docker.NewCLI(c.socket))

	source := &engineSource{}
	s.notifier = notify.NewService(ctx, source, c.log)
	s.notifier.SetHooks(s.notifyHooks(ctx))
	if err := s.notifier.Reload(cfg, s.conns); err != nil {
		// A channel whose connection lacks its secret must not keep the agent from starting (the secret is written through
		// the API, which needs the agent): the notifications start when it is there (see reloadConnections).
		c.log.Warn("notifications are off until their connections are complete", "err", err)
	}

	// A managed database server asks the database service whether a backup or restore runs; the database service reaches
	// the managed databases through the manager: each is given to the other once both exist.
	busy := func(ref model.Ref) bool { return s.dbs.Busy(ref) }
	deploying := func(ctx context.Context) bool {
		running, err := s.st.Running(ctx)
		return err != nil || len(running) > 0
	}
	s.pg = platformdb.New(platformdb.Options{Engine: s.admin, Connections: s.conns, Busy: busy, Backup: s.backupBeforeUpdate, Deploying: deploying,
		Moved: func(version int) { s.postgresMoved(ctx, version) }, DataDir: c.dataDir, Log: c.log})
	s.mysql = platformdb.New(platformdb.Options{Kind: platformdb.MySQL, Engine: s.admin, Connections: s.conns, Busy: busy, Backup: s.backupBeforeUpdate, Deploying: deploying, DataDir: c.dataDir, Log: c.log})
	s.dbs = databases.New(databases.Options{Store: s.st, Engine: s.admin, Connections: s.conns, Managed: s.pg, MySQL: s.mysql,
		Files: s.mgr, Secrets: s.sec, Version: c.version, Emit: s.notifier, DataDir: c.dataDir, Log: c.log})
	seam := databaseSeam{pg: s.pg, mysql: s.mysql, dbs: s.dbs}

	runner := steps.New(steps.Deps{Engine: s.admin, Builder: s.builder, Registries: regs, Backups: s.dbs, Log: c.log})
	workspaces := steps.NewWorkspaces(c.dataDir)
	// What a crash left behind: workspaces nobody will use again, and the containers of steps that were running.
	if err := workspaces.Purge(); err != nil {
		c.log.Warn("could not remove the workspaces of an earlier run", "err", err)
	}
	if _, err := steps.Sweep(ctx, s.admin, c.log); err != nil {
		return s, fmt.Errorf("sweep the containers of interrupted steps: %w", err)
	}

	s.pastLogs = pastlogs.New(filepath.Join(c.dataDir, "logs"))
	// The known vulnerabilities of images: of those that run here when the server file asks for it, and of those a
	// service that refuses some is about to run.
	s.images = imagescan.New(s.admin, filepath.Join(c.dataDir, "image-scan"),
		func() (time.Duration, bool) { return s.mgr.Current().Server.ImageScanEvery() },
		func() bool { return s.mgr.Current().GatesImages() }, c.log)
	s.engine = deploy.New(deploy.Options{
		Docker: s.admin, Store: s.st, Secrets: s.sec, Steps: runner, Proxy: driver, Builder: s.builder, Workspaces: workspaces,
		Registries: regs, Databases: seam, Scanner: s.images, Emitter: s.notifier, PastLogs: s.pastLogs, DataDir: c.dataDir, Log: c.log, Server: cfg.Server.Name,
	}, cfg)
	s.engine.SetDatabaseEnsurer(seam)
	source.eng.Store(s.engine)
	s.images.Alert(imagescan.Alerts{Emit: s.notifier.Emit, Accepted: s.engine.AcceptsVulnerability})
	s.engine.OnPreviewRemoval(s.auditPreviewRemoval)
	// A restore over a volume or a sqlite file cut short by a stop of the agent is settled, and what it had stopped started
	// again. It holds its services first, so that no deployment resumes beside it.
	s.dbs.SetServices(s.engine)
	s.dbs.Reload(cfg.Instances(), cfg.Server)
	// The deployments that resume need the addresses of their databases.
	managed := append(cfg.Instances(), cfg.PreviewDatabases()...)
	s.pg.Reload(managed, cfg.Server)
	s.mysql.Reload(managed, cfg.Server)
	if err := s.dbs.RecoverRestores(); err != nil {
		return s, fmt.Errorf("recover interrupted restores: %w", err)
	}
	if err := s.engine.Recover(ctx); err != nil {
		return s, fmt.Errorf("recover interrupted deployments: %w", err)
	}
	s.background(func() { s.engine.RunReconciler(ctx, reconcileEvery) })
	// Generated environments expire, and a removed template takes its instances with it.
	s.background(func() { s.engine.RunSweeper(ctx) })
	// Static and files services with `on: {watch: true}` are published again when their files change in source.dir.
	s.background(func() { s.engine.RunWatcher(ctx) })

	s.sched = jobs.New(s.st, runner, jobEnv{cfg: s.mgr.Current, sec: s.sec, dbs: seam, join: func(ctx context.Context, in model.Instance) (string, []string, error) {
		return s.engine.JoinNetworks(ctx, deploy.Instance{Instance: in})
	}}, s.dbs, s.notifier, c.log)
	if err := s.sched.Recover(ctx); err != nil {
		return s, fmt.Errorf("recover interrupted jobs: %w", err)
	}
	instances := cfg.Instances()
	s.sched.Reload(instances)
	s.background(func() { s.sched.Serve(ctx) })

	// A restore test cut short by a stop of the agent left a scratch database behind: it is dropped now.
	if err := s.dbs.RecoverRestoreTests(ctx); err != nil {
		return s, fmt.Errorf("recover interrupted restore tests: %w", err)
	}
	// The server itself, when the server file asks for it: its configuration and its secrets live nowhere else.
	s.background(func() { s.dbs.RunServerBackups(ctx, time.Minute) })
	// Nothing runs until a project declares a managed database; then the instance is brought up at once and kept up,
	// whatever happened to its container (or to Docker) meanwhile.
	s.background(func() { s.pg.Run(ctx, databaseReconcileEvery) })
	s.background(func() { s.mysql.Run(ctx, databaseReconcileEvery) })

	// A short record of what the containers and the host use, for the dashboard's charts; the disk is the one under the
	// agent's data.
	recorder := statshistory.New(docker.New(c.socket), s.st, c.log)
	s.recorder = recorder
	recorder.SampleHost(func() sysinfo.Host { return sysinfo.Read(sysinfo.ProcDir(), c.dataDir, "/") }, s.st)
	s.background(func() { recorder.Run(ctx) })
	// What the proxy serves, from its access log when the server file names one; each host is put on its route's service.
	s.traffic = traffic.New(traffic.Options{Path: func() string { return s.mgr.Current().Server.ProxyAccessLog() }, Hosts: s.engine.ServedHosts, Sink: s.st, Log: c.log})
	s.engine.SetVisitors(s.traffic)
	s.background(func() { s.traffic.Run(ctx) })
	s.background(func() { s.images.Run(ctx) })
	// The updates those images have in their registries, when the server file asks for it.
	s.updates = imagewatch.New(s.admin, regs, filepath.Join(c.dataDir, "image-updates.json"), func() (time.Duration, bool) { return s.mgr.Current().Server.ImageUpdatesEvery() }, s.notifier.Emit, c.log)
	s.dbs.SetImageCheck(s.updates.Has)
	// The images of the services that take their updates are looked at whatever the server file says, and deployed here; so
	// are those of the managed database servers, which a person updates.
	s.updates.Follow(func(ctx context.Context) []string {
		return slices.Concat(s.engine.FollowedImages(ctx), s.pg.Images(), s.mysql.Images())
	})
	s.engine.SetImageOffers(s.updates)
	s.background(func() { s.updates.Run(ctx) })
	s.background(func() { s.engine.RunImageUpdates(ctx) })
	// When the services went down and came back, as the alerts judge it, whether or not notifications are configured.
	s.background(func() { notify.NewAvailabilityWatcher(s.engine, s.st, c.log).Run(ctx) })
	s.background(func() { s.pruneLoop(ctx) })
	// The build cache is kept under the size the server file sets, when it sets one.
	s.background(func() {
		s.builder.KeepCache(ctx, func() int64 { return s.mgr.Current().Server.RetentionPolicy().BuildCache }, s.admin.PruneBuildCache, s.buildCachePruned)
	})
	// Pending updates and a restart that is needed: looked at in the background, the commands are slow.
	s.hostCheck = hostcheck.New()
	s.background(func() { s.hostCheck.Watch(ctx) })
	s.background(func() { s.mgr.Watch(ctx, configPollEvery) })
	// The restarts of the machine somebody planned, and the check of what came back after one.
	s.restarts = restart.New(restart.Options{
		Dir: filepath.Join(c.dataDir, restart.Dir), Unit: c.restartUnit, Working: s.working, Backup: s.backupAll, Running: s.running,
		Emit: s.notifier.Emit, Audit: s.auditRestart, Log: c.log,
	})
	s.background(func() { s.restarts.Run(ctx) })

	c.log.Info("agent state opened", "config", c.configDir, "data", c.dataDir, "services", len(instances), "proxy", s.hasProxy.Load())
	return s, nil
}

// backupBeforeUpdate backs a managed database up before its server is updated, like the first step of a deployment does. One
// that asks for no backup has none.
func (s *stack) backupBeforeUpdate(ctx context.Context, ref model.Ref) error {
	for _, in := range s.mgr.Current().Instances() {
		if db, ok := in.Service.Spec.(*model.Database); ok && in.Ref == ref && db.Backups != nil {
			return s.dbs.BackupBeforeDeploy(ctx, ref, func(line string) { s.log.Info("backup before an update", "database", ref.String(), "output", line) })
		}
	}
	return nil
}

// working names what a restart of the machine would cut short.
func (s *stack) working(ctx context.Context) ([]string, error) {
	var out []string
	deployments, err := s.st.Running(ctx)
	if err != nil {
		return nil, err
	}
	for _, d := range deployments {
		out = append(out, "the deployment of "+d.Ref.String())
	}
	runs, err := s.st.RunningJobRuns(ctx)
	if err != nil {
		return nil, err
	}
	for _, r := range runs {
		out = append(out, "the run of "+r.Ref.String())
	}
	if !s.builder.Idle(func() {}) {
		out = append(out, "a build")
	}
	if s.pg.Working() || s.mysql.Working() {
		out = append(out, "an operation on a managed database server")
	}
	return out, nil
}

// running lists the services that run, whatever version they have.
func (s *stack) running(ctx context.Context) ([]string, error) {
	list, err := s.engine.Status(ctx)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, st := range list {
		if st.State == deploy.StateLive || st.State == deploy.StateStale {
			out = append(out, st.Ref.String())
		}
	}
	return out, nil
}

// backupAll backs up every database that has backups, like the first step of a deployment does, and says how many.
func (s *stack) backupAll(ctx context.Context) (int, error) {
	n := 0
	for _, in := range s.mgr.Current().Instances() {
		if db, ok := in.Service.Spec.(*model.Database); !ok || db.Backups == nil {
			continue
		}
		if err := s.dbs.BackupBeforeDeploy(ctx, in.Ref, func(line string) { s.log.Info("backup before a restart", "database", in.Ref.String(), "output", line) }); err != nil {
			return n, fmt.Errorf("%s: %w", in.Ref, err)
		}
		n++
	}
	return n, nil
}

// auditRestart records in the audit log what a planned restart of the machine did.
func (s *stack) auditRestart(action, detail string) {
	err := s.st.AddAudit(context.Background(), store.AuditEntry{
		At: time.Now(), Actor: "agent", Method: "AGENT", Path: "/v2/server/restart", Action: action, Status: http.StatusOK, Detail: detail,
	})
	if err != nil {
		s.log.Warn("could not record the restart of the server", "err", err)
	}
}

// postgresMoved writes the version the managed PostgreSQL runs now in the server file, and tells the dashboards.
func (s *stack) postgresMoved(ctx context.Context, version int) {
	op := model.Op{Op: model.OpSet, Path: []any{"platform", "postgres", "version"}, Value: version}
	out, err := s.mgr.PatchServer(ctx, []model.Op{op}, confmgr.Change{Comment: fmt.Sprintf("PostgreSQL runs version %d now", version), Actor: "keelson"})
	if err != nil {
		s.log.Warn("could not write the version of the managed PostgreSQL in the server file", "version", version, "err", err)
	}
	data, err := json.Marshal(apitypes.ConfigChange{Hash: out.Hash, Source: apitypes.ConfigAPI})
	if err == nil {
		_, err = s.st.AddServerEvent(ctx, store.ServerEvent{Time: time.Now().UTC(), Type: string(apitypes.EventConfigChanged), Data: data})
	}
	if err != nil {
		s.log.Warn("could not tell the dashboards about the version of the managed PostgreSQL", "err", err)
	}
}

// openState takes the lock on the data directory and opens the database in it.
func openState(dataDir string, s *stack) (release func(), err error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(dataDir, "agent.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		return nil, fmt.Errorf("another keelson-agent is using %s: stop it first", dataDir)
	}
	if s.st, err = store.Open(filepath.Join(dataDir, "agent.db")); err != nil {
		lock.Close()
		return nil, fmt.Errorf("open database: %w", err)
	}
	return func() { s.st.Close(); lock.Close() }, nil
}

// notifyHooks are what the notifier needs besides the services' states.
func (s *stack) notifyHooks(ctx context.Context) notify.Hooks {
	return notify.Hooks{
		Ledger: notify.OpenLedger(filepath.Join(s.cfg.dataDir, "notifications.json"), s.log),
		Engine: func(ctx context.Context) (string, error) {
			info, err := s.admin.Info(ctx)
			if err != nil {
				return "", err
			}
			return info.RootDir, nil
		},
		Host:         func(paths ...string) sysinfo.Host { return sysinfo.Read(sysinfo.ProcDir(), paths...) },
		DataPaths:    []string{s.cfg.dataDir},
		DiskForecast: func(ctx context.Context) (*store.DiskForecast, error) { return s.st.DiskForecast(ctx, time.Now()) },
		Version:      s.cfg.version,
		Proven: func(ctx context.Context, at time.Time) error {
			return s.st.RecordProof(ctx, store.ProofAlert, model.Ref{}, at)
		},
		CertNames: func() []string { return notify.CertNames(s.mgr.Current()) },
		CertProbe: notify.LocalCertProbe,
		Traffic: func(ctx context.Context, since time.Time) ([]notify.TrafficCount, error) {
			windows, err := s.st.TrafficWindows(ctx, since)
			out := make([]notify.TrafficCount, len(windows))
			for i, w := range windows {
				out[i] = notify.TrafficCount{Host: w.Host, Ref: w.Ref, Requests: w.Requests, Errors: w.Errors}
			}
			return out, err
		},
	}
}

// auditPreviewRemoval records in the audit log a generated environment the engine removed on its own.
func (s *stack) auditPreviewRemoval(r deploy.PreviewRemoval) {
	err := s.st.AddAudit(context.Background(), store.AuditEntry{
		At: time.Now(), Actor: "agent", Method: "AGENT", Path: "/v2/projects/" + r.Project + "/environments/" + r.Env,
		Action: r.Action, Status: http.StatusOK, Detail: r.Detail,
	})
	if err != nil {
		s.log.Warn("could not record the removal of an environment", "environment", r.Env, "err", err)
	}
}

// buildCachePruned records what keeping the build cache under its limit removed, or why it could not.
func (s *stack) buildCachePruned(freed, limit int64, err error) {
	if err != nil {
		s.log.Warn("could not prune the build cache", "err", err)
		return
	}
	if freed == 0 {
		return
	}
	s.log.Info("pruned the build cache", "freed", freed, "limit", limit)
	err = s.st.AddAudit(context.Background(), store.AuditEntry{
		At: time.Now(), Actor: "agent", Method: "AGENT", Path: "/v2/system/cleanup", Action: "system.prune_build_cache",
		Status: http.StatusOK, Detail: fmt.Sprintf("%d bytes of build cache removed to keep it under %s (platform.retention.build_cache)", freed, model.Size(limit)),
	})
	if err != nil {
		s.log.Warn("could not record the pruning of the build cache", "err", err)
	}
}

// pruneLoop deletes what is past the retention policy of the server file now and every hour, so that nothing is kept
// for ever.
func (s *stack) pruneLoop(ctx context.Context) {
	for {
		p := s.mgr.Current().Server.RetentionPolicy()
		res, err := s.st.Prune(ctx, store.RetentionPolicy{
			Deployments: p.Deployments, Logs: p.Logs, Stats: p.Stats, ServerEvents: p.Logs,
			TrafficMinutes: store.TrafficMinutesKept, TrafficHours: store.TrafficHoursKept,
		}, time.Now())
		if err != nil && ctx.Err() == nil {
			s.log.Warn("could not prune the history", "err", err)
		} else if err == nil && res != (store.PruneResult{}) {
			s.log.Info("pruned the history", "deployments", res.Deployments, "events", res.Events, "job_runs", res.JobRuns, "stats", res.Stats, "server_events", res.ServerEvents, "traffic", res.Traffic)
		}
		if n, err := s.pastLogs.Prune(p.Logs); err != nil {
			s.log.Warn("could not prune the past logs", "err", err)
		} else if n > 0 {
			s.log.Info("pruned the past logs", "logs", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(pruneEvery):
		}
	}
}

// reloadConnections makes what follows the connections read them again: the notification channels hold their
// credentials. Jobs, backups and registries read the secrets at every use and need nothing.
func (s *stack) reloadConnections() {
	if err := s.notifier.Reload(s.mgr.Current(), s.conns); err != nil {
		s.log.Warn("notifications are off until their connections are complete", "err", err)
	}
}

// apiDeps are the parts of the stack the API serves; the caller adds the transport (token, TLS, enrolment).
func (s *stack) apiDeps() api.Deps {
	return api.Deps{
		Version: s.cfg.version, Logger: s.log, DataDir: s.cfg.dataDir, DeploySecret: s.cfg.secret,
		Store: s.st, Config: s.mgr, Secrets: s.sec,
		Engine: s.engine, Docker: s.admin, ProxySetup: s.proxySetup, Jobs: s.sched, Databases: s.dbs, Postgres: s.pg, MySQL: s.mysql, Notifier: s.notifier, Builds: s.builder, Traffic: s.traffic, Counters: s.recorder, HostCheck: s.hostCheck, PastLogs: s.pastLogs, Images: s.images, ImageUpdates: s.updates, Sites: sitecheck.New(), Restarts: s.restarts,
		OnConnectionsChanged: s.reloadConnections,
		ProbeConnection:      probeConnection(s.conns, s.dbs.TestDestination, s.log),
		Clone:                s.dbs.Clone,
		RemoveVolume:         s.admin.RemoveVolume,
		RemoveNetwork: func(ctx context.Context, project string) error {
			return s.admin.RemoveNetwork(ctx, model.ProjectNetwork(project), platformdb.PostgreSQL.Container, platformdb.MySQL.Container)
		},
	}
}

// beginShutdown stops the creation and removal of previews; the sweeper has stopped with the context.
func (s *stack) beginShutdown() { s.engine.BeginShutdown() }

// shutdownStep is one wait of the drain.
type shutdownStep struct {
	name    string
	timeout time.Duration
	// wait returns false when what it waits for is still running at the timeout; why says what that costs.
	wait func(timeout time.Duration) bool
	why  string
}

// drainSteps are what is waited for after the API stopped taking requests, in the order they are waited for: the
// deployments first (they are the longest and the reason for the long stop timeout of the unit); then the managed
// PostgreSQL, whose operation is cut short by the shutdown and repeated by its client (every step is idempotent); then
// the databases, which cancel the backups the scheduler runs and the restores, removing their containers; then the managed
// MySQL, which drops what those made on it; last the jobs.
func (s *stack) drainSteps() []shutdownStep {
	return []shutdownStep{
		{"deployments", 60 * time.Second, s.engine.Wait, "deployments still running at exit; they are reconciled at the next start"},
		{"postgres", 30 * time.Second, s.pg.Shutdown, "an operation on the managed PostgreSQL is still running at exit; repeat it after the next start"},
		{"databases", 30 * time.Second, s.dbs.Shutdown, "a backup or restore is still running at exit; it is marked failed at the next start"},
		{"mysql", 30 * time.Second, s.mysql.Shutdown, "an operation on the managed MySQL is still running at exit; repeat it after the next start"},
		{"jobs", 30 * time.Second, s.sched.Shutdown, "jobs still running at exit; they are marked failed at the next start"},
	}
}

// drain waits for what is still running.
func (s *stack) drain(log *slog.Logger) {
	for _, step := range s.drainSteps() {
		if !step.wait(step.timeout) {
			log.Warn(step.why)
		}
	}
}

// close stops the background loops and waits for them, flushes the queued notifications, after the last deployment ended,
// and releases the state. It is safe on a stack that did not finish starting.
func (s *stack) close() {
	if s.stop != nil {
		s.stop()
	}
	done := make(chan struct{})
	go func() {
		s.bg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(backgroundStopTimeout):
		if s.log != nil {
			s.log.Warn("a background loop did not stop in time: the state is released anyway")
		}
	}
	if s.notifier != nil {
		s.notifier.Close(10 * time.Second)
	}
	if s.release != nil {
		s.release()
	}
}

// backgroundStopTimeout bounds the wait for the background loops when the stack closes.
const backgroundStopTimeout = 15 * time.Second

// stackApplier hands a new configuration to every part that follows it. The manager asks before it writes anything: a
// part that cannot follow refuses, and none of them changes.
type stackApplier struct{ s *stack }

func (a stackApplier) Prepare(old, next *model.Config) (confmgr.Commit, error) {
	s := a.s
	// The channels are made from the new definitions of the connections, which are not yet the configuration in force.
	apply, err := s.notifier.Prepare(next, connections{cfg: func() *model.Config { return next }, sec: s.sec})
	if err != nil {
		return nil, err
	}
	return &stackCommit{s: s, next: next, notifications: apply}, nil
}

func hasProxy(cfg *model.Config) bool {
	return cfg.Server.Platform != nil && cfg.Server.Platform.Proxy != nil
}

type stackCommit struct {
	s             *stack
	next          *model.Config
	notifications func()
}

// Commit puts the configuration in force: the engine stops what the file stops and tells the proxy, the jobs and the
// databases follow their services, the channels their definitions.
func (c *stackCommit) Commit() {
	// A server file that gains platform.proxy (the dashboard's "Enable the proxy") has the engine drive a proxy from now on,
	// and one that loses it stops. The driver is set before the engine reads the new configuration: its reconcile loads the
	// routes into the proxy at once.
	if has := hasProxy(c.next); has != c.s.hasProxy.Load() {
		if has {
			c.s.engine.SetProxy(proxy.New())
		} else {
			c.s.engine.SetProxy(nil)
		}
		c.s.hasProxy.Store(has)
	}
	instances := c.next.Instances()
	c.s.engine.Reload(c.next)
	c.s.sched.Reload(instances)
	c.s.dbs.Reload(instances, c.next.Server)
	managed := append(instances, c.next.PreviewDatabases()...)
	c.s.pg.Reload(managed, c.next.Server)
	c.s.mysql.Reload(managed, c.next.Server)
	c.notifications()
}

// Rollback drops the prepared change: nothing was live.
func (c *stackCommit) Rollback() {}

// snapshotLoop keeps a copy of agent.db a day: the deployment history, what serves, the environments and the ledgers.
// Seven copies stay, in the data directory (the same disk: they are for a corrupted or replaced file, not for the loss of
// the machine, which is what the dashboard's own backup and the server's are for). A copy is skipped when a recent one
// exists.
func snapshotLoop(ctx context.Context, st *store.Store, dir string, log *slog.Logger) {
	const every, keep = 20 * time.Hour, 7
	for {
		if path, err := st.SnapshotInto(ctx, dir, time.Now(), every, keep); err != nil && ctx.Err() == nil {
			log.Warn("could not copy the agent database", "dir", dir, "err", err)
		} else if path != "" {
			log.Info("copied the agent database", "to", path)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Hour):
		}
	}
}
