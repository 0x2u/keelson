package model

import (
	"slices"
	"strings"
	"time"
)

// What a key left out of a file means. The structs keep exactly what the file says (nil is "not written"); the methods of
// this file answer with the default, so that an engine never repeats a number. Every method is a pure function of its
// receiver. Those of Run, Health, Canary, Analysis and Env accept a nil receiver: a service without `run:` is a service
// with every default of run.

// Strategies and orders of a container deployment.
const (
	// StrategySwitch starts the new version next to the old one and moves the traffic once it is fit (blue/green).
	StrategySwitch = "switch"
	// StrategyReplace stops the old version and starts the new one in its place.
	StrategyReplace = "replace"
	// OrderStartFirst (replace) starts the new version before the old one stops.
	OrderStartFirst = "start_first"
	// OrderStopFirst (replace) never runs two instances at once.
	OrderStopFirst = "stop_first"
)

// Defaults of a container.
const (
	DefaultStopTimeout    = 10 * time.Second
	DefaultHealthTimeout  = 90 * time.Second
	DefaultStableAfter    = 10 * time.Second
	DefaultHealthInterval = time.Second
	DefaultDrain          = 5 * time.Second
	DefaultSoak           = 30 * time.Second
	DefaultCanaryHold     = time.Minute
	// DefaultKeepImages is how many versions of a container service stay on the server.
	DefaultKeepImages = 3
	// DefaultKeepVersions is how many version directories a static or files service keeps (the one that serves, and what
	// a rollback goes back to).
	DefaultKeepVersions = 3
	DefaultRestart      = "unless-stopped"
	// DefaultPortEnv is the variable that tells a service on host ports which one to listen on.
	DefaultPortEnv = "PORT"

	DefaultLogDriver  = "json-file"
	DefaultLogMaxSize = 10 << 20
	DefaultLogMaxFile = 3

	// DefaultPrometheus is where an analysis looks for Prometheus when it names no address.
	DefaultPrometheus     = "http://127.0.0.1:9090"
	DefaultMetricInterval = 10 * time.Second
	// DefaultFailureLimit is how many evaluations in a row must be bad before a deployment is rolled back.
	DefaultFailureLimit = 3
	// NoDataPass counts an empty answer of Prometheus as good, NoDataFail as bad, NoDataIgnore as no evaluation.
	NoDataPass   = "pass"
	NoDataFail   = "fail"
	NoDataIgnore = "ignore"
)

// ---- run ----------------------------------------------------------------------------------------------------------

// EffectiveStrategy is how a new version replaces the old one: the declared strategy, else switch for a service a route
// targets (routed), else replace.
func (r *Run) EffectiveStrategy(routed bool) string {
	switch {
	case r != nil && r.Strategy != "":
		return r.Strategy
	case routed:
		return StrategySwitch
	}
	return StrategyReplace
}

// EffectiveOrder is the order of a replace: the declared one, else start_first. A service on fixed host ports cannot run
// two instances, so without a declaration it is stop_first (the file refuses start_first there).
func (r *Run) EffectiveOrder() string {
	switch {
	case r != nil && r.Order != "":
		return r.Order
	case r != nil && (len(r.Publish) > 0 || len(r.Port.Host) > 0):
		return OrderStopFirst
	}
	return OrderStartFirst
}

// Stop is the grace period before a container is killed.
func (r *Run) Stop() time.Duration {
	if r == nil || r.StopTimeout == nil {
		return DefaultStopTimeout
	}
	return r.StopTimeout.Std()
}

// DrainFor is how long the previous version keeps running after the traffic moved. Only a switch has one.
func (r *Run) DrainFor(strategy string) time.Duration {
	switch {
	case strategy != StrategySwitch:
		return 0
	case r == nil || r.Drain == nil:
		return DefaultDrain
	}
	return r.Drain.Std()
}

// SoakFor is how long the new version is watched after the traffic moved. Only a switch has one.
func (r *Run) SoakFor(strategy string) time.Duration {
	switch {
	case strategy != StrategySwitch:
		return 0
	case r == nil || r.Soak == nil:
		return DefaultSoak
	}
	return r.Soak.Std()
}

// ImagesToKeep is how many versions of the service stay on the server.
func (r *Run) ImagesToKeep() int {
	if r == nil || r.KeepImages == nil {
		return DefaultKeepImages
	}
	return *r.KeepImages
}

// RestartPolicy is the Docker restart policy: it comes back after a reboot or a crash unless it was stopped.
func (r *Run) RestartPolicy() string {
	if r == nil || r.Restart == "" {
		return DefaultRestart
	}
	return r.Restart
}

// PortEnvName is the variable a service on host ports is told its port through.
func (r *Run) PortEnvName() string {
	if r == nil || r.Port.Env == "" {
		return DefaultPortEnv
	}
	return r.Port.Env
}

// HealthSpec is the health of the run, nil when none was written.
func (r *Run) HealthSpec() *Health {
	if r == nil {
		return nil
	}
	return r.Health
}

// LogSettings is how Docker keeps a container's output, every default filled in.
type LogSettings struct {
	Driver  string
	MaxSize Size
	MaxFile int
}

// LogSettings returns the log options of the run with the defaults filled in, so that every container rotates its logs.
func (r *Run) LogSettings() LogSettings {
	out := LogSettings{Driver: DefaultLogDriver, MaxSize: DefaultLogMaxSize, MaxFile: DefaultLogMaxFile}
	if r == nil || r.Log == nil {
		return out
	}
	if r.Log.Driver != "" {
		out.Driver = r.Log.Driver
	}
	if r.Log.MaxSize != nil {
		out.MaxSize = *r.Log.MaxSize
	}
	if r.Log.MaxFile != nil {
		out.MaxFile = *r.Log.MaxFile
	}
	return out
}

// ---- health -------------------------------------------------------------------------------------------------------

// Kinds of probe.
const (
	// ProbeAuto is a service without a probe: the image's HEALTHCHECK when it declares one, else none.
	ProbeAuto   = "auto"
	ProbeHTTP   = "http"
	ProbeTCP    = "tcp"
	ProbeExec   = "exec"
	ProbeDocker = "docker"
	ProbeNone   = "none"
)

// Probe is the one probe a health block chose, its short form (`path:`) read as an HTTP one.
type Probe struct {
	Kind string
	// Path and Status are an HTTP probe's: Status 0 accepts any 2xx or 3xx.
	Path   string
	Status int
	// Port is the port of an HTTP or a TCP probe; 0 on an HTTP probe is the port the service listens on.
	Port int
	// Command is an exec probe's.
	Command []string
}

// Probe says what to check. A nil health, or one that only sets timings, is ProbeAuto.
func (h *Health) Probe() Probe {
	switch {
	case h == nil:
		return Probe{Kind: ProbeAuto}
	case h.HTTP != nil:
		return Probe{Kind: ProbeHTTP, Path: h.HTTP.Path, Status: h.HTTP.Status, Port: h.HTTP.Port}
	case h.Path != "":
		return Probe{Kind: ProbeHTTP, Path: h.Path}
	case h.TCP != nil:
		return Probe{Kind: ProbeTCP, Port: h.TCP.Port}
	case len(h.Exec) > 0:
		return Probe{Kind: ProbeExec, Command: slices.Clone(h.Exec)}
	case h.Docker:
		return Probe{Kind: ProbeDocker}
	case h.None:
		return Probe{Kind: ProbeNone}
	}
	return Probe{Kind: ProbeAuto}
}

// Wait bounds the wait for a new version to become healthy.
func (h *Health) Wait() time.Duration {
	if h == nil || h.Timeout == nil {
		return DefaultHealthTimeout
	}
	return h.Timeout.Std()
}

// Stable is how long a version must stay up (or healthy) before the traffic moves.
func (h *Health) Stable() time.Duration {
	if h == nil || h.StableAfter == nil {
		return DefaultStableAfter
	}
	return h.StableAfter.Std()
}

// StableAfterSet says the file gave stable_after: an image with a HEALTHCHECK then has to stay healthy that long.
func (h *Health) StableAfterSet() bool { return h != nil && h.StableAfter != nil }

// Every is the time between two checks.
func (h *Health) Every() time.Duration {
	if h == nil || h.Interval == nil {
		return DefaultHealthInterval
	}
	return h.Interval.Std()
}

// ---- canary, analysis ---------------------------------------------------------------------------------------------

// HoldFor is how long each step is watched before the next one.
func (c *Canary) HoldFor() time.Duration {
	if c == nil || c.Hold == nil {
		return DefaultCanaryHold
	}
	return c.Hold.Std()
}

// Duration is the time the steps take: zero without a canary.
func (c *Canary) Duration() time.Duration {
	if c == nil {
		return 0
	}
	return time.Duration(len(c.Steps)) * c.HoldFor()
}

// Every is how often the metrics are asked.
func (a *Analysis) Every() time.Duration {
	if a == nil || a.Interval == nil {
		return DefaultMetricInterval
	}
	return a.Interval.Std()
}

// Limit is how many bad evaluations in a row roll the deployment back.
func (a *Analysis) Limit() int {
	if a == nil || a.FailureLimit == nil {
		return DefaultFailureLimit
	}
	return *a.FailureLimit
}

// OnNoData is what an empty answer counts as: pass by default (a quiet service has no traffic to judge).
func (a *Analysis) OnNoData() string {
	if a == nil || a.NoData == "" {
		return NoDataPass
	}
	return a.NoData
}

// PrometheusAddress is the address to query, without a trailing slash.
func (a *Analysis) PrometheusAddress() string {
	if a == nil || a.Address == "" {
		return DefaultPrometheus
	}
	return strings.TrimRight(a.Address, "/")
}

// ---- static, files ------------------------------------------------------------------------------------------------

// KeepVersions is how many version directories stay.
func (s *Static) KeepVersions() int { return keepVersions(s.Keep) }

// KeepVersions is how many version directories stay.
func (f *Files) KeepVersions() int { return keepVersions(f.Keep) }

func keepVersions(n *int) int {
	if n == nil {
		return DefaultKeepVersions
	}
	return *n
}

// ---- jobs and backups ---------------------------------------------------------------------------------------------

// Defaults of the run of a schedule.
const (
	DefaultJobTimeout = time.Minute
	// DefaultAlertAfter is how many failures in a row raise an alert.
	DefaultAlertAfter = 1
	// DefaultRealertAfter is how long a failure streak that keeps going waits before the alert is repeated; 0 never repeats.
	DefaultRealertAfter = 24 * time.Hour

	DefaultBackupTimeout       = 30 * time.Minute
	DefaultBackupKeep          = 14
	DefaultBackupKeepPreDeploy = 5

	DefaultDatabasePort = 5432
	// DefaultDatabaseNetwork is the network the agent reaches an external database on.
	DefaultDatabaseNetwork = "host"
)

// runPolicy holds what a job and the backups of a database share.
type runPolicy struct {
	timezone     string
	timeout      *Duration
	alertAfter   *int
	realertAfter *Duration
}

func (s runPolicy) location() *time.Location { return jobLocation(s.timezone) }

func (s runPolicy) runTimeout(def time.Duration) time.Duration {
	if s.timeout == nil {
		return def
	}
	return s.timeout.Std()
}

func (s runPolicy) alertThreshold() int {
	if s.alertAfter == nil {
		return DefaultAlertAfter
	}
	return *s.alertAfter
}

func (s runPolicy) realert() time.Duration {
	if s.realertAfter == nil {
		return DefaultRealertAfter
	}
	return s.realertAfter.Std()
}

func (j *Job) sched() runPolicy {
	return runPolicy{j.Timezone, j.Timeout, j.AlertAfter, j.RealertAfter}
}

func (b *Backups) sched() runPolicy {
	return runPolicy{b.Timezone, b.Timeout, b.AlertAfter, b.RealertAfter}
}

// Cron is the schedule of the job: a cron expression, a descriptor or "@every 10m". Empty: on demand only.
func (j *Job) Cron() string { return j.Schedule }

// Location is the timezone of the schedule, UTC when none is given.
func (j *Job) Location() *time.Location { return j.sched().location() }

// RunTimeout is how long a run may take.
func (j *Job) RunTimeout() time.Duration { return j.sched().runTimeout(DefaultJobTimeout) }

// AlertThreshold is how many failures in a row raise the alert.
func (j *Job) AlertThreshold() int { return j.sched().alertThreshold() }

// Realert is how long a continuing failure streak waits before the alert is sent again; 0 means never.
func (j *Job) Realert() time.Duration { return j.sched().realert() }

// Location is the timezone of the schedule, UTC when none is given.
func (b *ServerBackups) Location() *time.Location { return jobLocation(b.Timezone) }

// KeepCount is how many of the newest backups of the server are kept.
func (b *ServerBackups) KeepCount() int {
	if b.Keep == nil {
		return DefaultBackupKeep
	}
	return *b.Keep
}

// Cron is the schedule of the backups.
func (b *Backups) Cron() string { return b.Schedule }

// Location is the timezone of the schedule, UTC when none is given.
func (b *Backups) Location() *time.Location { return b.sched().location() }

// RunTimeout is how long a backup may take.
func (b *Backups) RunTimeout() time.Duration { return b.sched().runTimeout(DefaultBackupTimeout) }

// AlertThreshold is how many failed backups in a row raise the alert.
func (b *Backups) AlertThreshold() int { return b.sched().alertThreshold() }

// Realert is how long a continuing failure streak waits before the alert is sent again; 0 means never.
func (b *Backups) Realert() time.Duration { return b.sched().realert() }

// KeepCount is how many of the newest scheduled backups are kept.
func (b *Backups) KeepCount() int {
	if b.Keep == nil {
		return DefaultBackupKeep
	}
	return *b.Keep
}

// KeepPreDeployCount is how many pre-deploy backups are kept (and as many pre-restore ones).
func (b *Backups) KeepPreDeployCount() int {
	if b.KeepPreDeploy == nil {
		return DefaultBackupKeepPreDeploy
	}
	return *b.KeepPreDeploy
}

// PortNumber is the port of an external database.
func (d *Database) PortNumber() int {
	if d.Port == 0 {
		return DefaultDatabasePort
	}
	return d.Port
}

// NetworkMode is the network an external database is reached on.
func (d *Database) NetworkMode() string {
	if d.Network == "" {
		return DefaultDatabaseNetwork
	}
	return d.Network
}

// ---- previews -----------------------------------------------------------------------------------------------------

// Preview defaults and limits. An instance is named pr-<number>; it lives until its pull request closes, its TTL ends, or
// newer instances push it out.
const (
	DefaultPreviewTTL = 168 * time.Hour
	DefaultPreviewMax = 5
	// MaxPreviewNumber is the largest pull request number an instance can have: it keeps names and domains short.
	MaxPreviewNumber = 999999
)

// PreviewTTL is how long an instance lives after its last deployment.
func (e *Env) PreviewTTL() time.Duration {
	if e == nil || e.TTL == nil {
		return DefaultPreviewTTL
	}
	return e.TTL.Std()
}

// PreviewMax is how many instances exist at once: creating one more removes the oldest.
func (e *Env) PreviewMax() int {
	if e == nil || e.Max == nil {
		return DefaultPreviewMax
	}
	return *e.Max
}
