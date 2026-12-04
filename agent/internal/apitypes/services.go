package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ServiceKind is the kind of a service.
type ServiceKind string

// The kinds of service (the implemented ones of the capability registry).
const (
	KindContainer ServiceKind = "container"
	KindStatic    ServiceKind = "static"
	KindFiles     ServiceKind = "files"
	KindJob       ServiceKind = "job"
	KindDatabase  ServiceKind = "database"
)

// ServiceState is the state of a service of an environment, computed from its last deployment and from what runs. The
// dashboard's "needs attention" derives from it alone: an old deliberate failure does not colour a healthy service.
type ServiceState string

// The states of a service.
const (
	// StateLive: what should serve serves and is healthy.
	StateLive ServiceState = "live"
	// StateDown: it should serve and does not answer its health probe, or its container is gone.
	StateDown ServiceState = "down"
	// StateDegraded: it serves but not fully: a canary is under watch, a probe fails intermittently, a deployment failed
	// and was rolled back.
	StateDegraded ServiceState = "degraded"
	// StateStopped: stopped on purpose (enabled: false, or the stop action).
	StateStopped ServiceState = "stopped"
	// StateBlocked: it does not apply here until something is provided; StateReason says what (a connection that is absent
	// from this server).
	StateBlocked ServiceState = "blocked"
	// StateStale: it serves and is healthy, but a secret or a connection it uses changed since its last deployment: it
	// needs a redeployment to see it. Stale says which.
	StateStale ServiceState = "stale"
	// StateUnknown: nothing is known yet (never deployed, or the engine does not answer).
	StateUnknown ServiceState = "unknown"
)

// HealthKind is the kind of health probe of a container service.
type HealthKind string

// The health probes (the implemented ones of the capability registry); empty when the service has none to show.
const (
	HealthHTTP   HealthKind = "http"
	HealthTCP    HealthKind = "tcp"
	HealthExec   HealthKind = "exec"
	HealthDocker HealthKind = "docker"
	HealthNone   HealthKind = "none"
)

// ServiceView is one service of one environment, as GET /v2/services/{ref} answers and as the lists of a project show it.
type ServiceView struct {
	model.Ref
	Kind    ServiceKind `json:"kind"`
	Enabled bool        `json:"enabled"`
	// Server is where the service is placed, when it is not on the server that answers.
	Server string       `json:"server,omitempty"`
	State  ServiceState `json:"state"`
	// StateReason says why for down, degraded and blocked: a sentence, never a secret.
	StateReason string `json:"state_reason,omitempty"`
	// Version is what serves now, in the terms of the kind (an image reference, a version identifier). Empty when nothing
	// does. PreviousVersion is where a rollback goes.
	Version         string `json:"version,omitempty"`
	PreviousVersion string `json:"previous_version,omitempty"`
	// LastDeployment is the latest deployment of the service, whatever its outcome.
	LastDeployment *DeploymentSummary `json:"last_deployment,omitempty"`
	// Hosts are the hostnames the proxy routes to the service.
	Hosts []string `json:"hosts"`
	// Health is the kind of probe a container service is judged by.
	Health HealthKind `json:"health,omitempty"`
	// Uses are what the service takes from outside its definition.
	Uses []UseView `json:"uses"`
	// Stale says what changed since the last deployment and that the service has not seen yet.
	Stale []StaleReason `json:"stale"`
	// Triggers say what deploys the service; a service without any is deployed on demand only.
	Triggers TriggerSummary `json:"triggers"`
	// Gate is "manual" when a deployment waits for an approval.
	Gate string `json:"gate,omitempty"`
	// BuildOn is the server that builds this service when it is not the one that answers (`build.on`): a deployment of a
	// commit is built there, and the image is handed to this server. Empty when this server builds its own.
	BuildOn string `json:"build_on,omitempty"`
	// BuildOnly is true on the server that builds a service it does not run: a deployment of it there builds the image and
	// stops (nothing is activated), so that the image can be exported to the server that runs the service.
	BuildOnly bool `json:"build_only,omitempty"`
	// Job and Database are set for the kinds that have more to show.
	Job      *JobInfo      `json:"job,omitempty"`
	Database *DatabaseInfo `json:"database,omitempty"`
	// UpdatedAt is when what serves last changed.
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
}

// StaleKind is what changed under a service.
type StaleKind string

// The things that make a service stale.
const (
	StaleSecret     StaleKind = "secret"
	StaleConnection StaleKind = "connection"
)

// StaleReason is one thing that changed after the last deployment of a service and that the service uses.
type StaleReason struct {
	Kind StaleKind `json:"kind"`
	// Name is the secret's name or the connection ("telegram/ops").
	Name string `json:"name"`
	// Scope is where the secret lives (see SecretInfo); absent for a connection.
	Scope     string    `json:"scope,omitempty"`
	ChangedAt time.Time `json:"changed_at"`
}

// TriggerSummary is what starts a deployment of a service.
type TriggerSummary struct {
	// Manual is true when the service has no trigger: it is deployed on demand only.
	Manual bool `json:"manual"`
	// PushBranches and PushPaths filter a push trigger; Push is true when there is one.
	Push         bool     `json:"push"`
	PushBranches []string `json:"push_branches"`
	PushPaths    []string `json:"push_paths"`
	// Tag is the glob of the tags that deploy.
	Tag string `json:"tag,omitempty"`
	// PullRequest is true when a pull request creates a preview.
	PullRequest bool `json:"pull_request"`
	// Workflow is the CI workflow whose success deploys.
	Workflow string `json:"workflow,omitempty"`
	// Watch is true when a change of the files in the project's source directory publishes them again. Absent from an
	// agent that does not have the trigger.
	Watch bool `json:"watch,omitempty"`
}

// JobAction is what a job does.
type JobAction string

// The actions of a job.
const (
	JobActionRun    JobAction = "run"
	JobActionHost   JobAction = "host"
	JobActionHTTP   JobAction = "http"
	JobActionBackup JobAction = "backup"
)

// JobInfo is what a job service shows besides its deployment.
type JobInfo struct {
	// Schedule is a cron expression; empty for a job that runs on demand only.
	Schedule string    `json:"schedule,omitempty"`
	Timezone string    `json:"timezone,omitempty"`
	Action   JobAction `json:"action"`
	Paused   bool      `json:"paused"`
	// NextRun is nil for a paused job and for one without a schedule.
	NextRun *time.Time `json:"next_run,omitempty"`
	LastRun *JobRun    `json:"last_run,omitempty"`
}

// DatabaseInfo is what a database service shows. It holds no password and no path to one.
type DatabaseInfo struct {
	Engine string `json:"engine"`
	// Managed is true for a database on the platform's PostgreSQL.
	Managed  bool   `json:"managed"`
	Host     string `json:"host,omitempty"`
	Port     int    `json:"port,omitempty"`
	Database string `json:"database,omitempty"`
	User     string `json:"user,omitempty"`
	Version  int    `json:"version,omitempty"`
	// Volume and Path are where a file-based database (sqlite) is: a project volume and the file in it, or an absolute
	// path on the server.
	Volume string `json:"volume,omitempty"`
	Path   string `json:"path,omitempty"`
	// HasPassword is true when the agent holds the password of the database.
	HasPassword bool `json:"has_password"`
	// Backups is absent when the database has no backup section.
	Backups *BackupInfo `json:"backups,omitempty"`
}

// BackupInfo is the backup section of a database and how its job went.
type BackupInfo struct {
	Schedule string `json:"schedule,omitempty"`
	Timezone string `json:"timezone,omitempty"`
	Keep     int    `json:"keep"`
	KeepDays int    `json:"keep_days"`
	Paused   bool   `json:"paused"`
	// Destinations are where backups go: "local:/dir" or a connection ("s3/backups").
	Destinations []string `json:"destinations"`
	// Recipients is how many age public keys the backups are encrypted to.
	Recipients int        `json:"recipients"`
	NextRun    *time.Time `json:"next_run,omitempty"`
	LastRun    *JobRun    `json:"last_run,omitempty"`
}

// Action is what POST /v2/services/{ref}/actions does to the running service.
type Action string

// The actions on a running service.
const (
	ActionStart   Action = "start"
	ActionStop    Action = "stop"
	ActionRestart Action = "restart"
)

// ActionRequest is the body of POST /v2/services/{ref}/actions. Stopping keeps the data and answers 503 on its routes; a
// service the file stops (enabled: false) cannot be started by an action.
type ActionRequest struct {
	Action Action `json:"action"`
}

// LogStream is the stream a log line was written to.
type LogStream string

// The streams of a container.
const (
	LogStdout LogStream = "stdout"
	LogStderr LogStream = "stderr"
)

// LogsQuery is the query of GET /v2/services/{ref}/logs, a server-sent stream of LogLine: the tail first, then the new
// lines until the client leaves.
type LogsQuery struct {
	// Tail is how many of the last lines to start with; 200 when absent.
	Tail int `json:"tail,omitempty"`
	// Since keeps the lines written at or after this time.
	Since *time.Time `json:"since,omitempty"`
	// Stream keeps one stream; both when absent.
	Stream LogStream `json:"stream,omitempty"`
}

// LogLine is one line of a container's log.
type LogLine struct {
	Time   time.Time `json:"time"`
	Stream LogStream `json:"stream"`
	Line   string    `json:"line"`
}

// StatsQuery is the query of GET /v2/services/{ref}/stats.
type StatsQuery struct {
	// Range is how far back to look; 24h when absent.
	Range HistoryRange `json:"range,omitempty"`
}

// StatsPoint is one point of the recorded history of a service: the average over a bucket of time and the highest value
// inside it. It follows the service across its deployments.
type StatsPoint struct {
	Time       time.Time `json:"time"`
	CPUPercent float64   `json:"cpu_percent"`
	CPUMax     float64   `json:"cpu_max"`
	MemUsage   uint64    `json:"mem_usage"`
	MemMax     uint64    `json:"mem_max"`
	MemLimit   uint64    `json:"mem_limit"`
}

// StatsHistory is GET /v2/services/{ref}/stats.
type StatsHistory struct {
	model.Ref
	// StepSeconds is the width of a point.
	StepSeconds int64 `json:"step_seconds"`
	// Points are oldest first.
	Points []StatsPoint `json:"points"`
}

// StatsSample is one live reading of the service's container: a frame of GET /v2/services/{ref}/stats/stream, one a second.
type StatsSample struct {
	Time       time.Time `json:"time"`
	CPUPercent float64   `json:"cpu_percent"`
	MemUsage   uint64    `json:"mem_usage"`
	MemLimit   uint64    `json:"mem_limit"`
	MemPercent float64   `json:"mem_percent"`
	NetRxBytes uint64    `json:"net_rx_bytes"`
	NetTxBytes uint64    `json:"net_tx_bytes"`
	Pids       int       `json:"pids"`
}

// AvailabilityQuery is the query of GET /v2/services/{ref}/availability.
type AvailabilityQuery struct {
	// Range is the window; 24h when absent.
	Range HistoryRange `json:"range,omitempty"`
}

// ServicesQuery is the query of GET /v2/projects/{project}/services.
type ServicesQuery struct {
	PageQuery
	// Env keeps the services of one environment.
	Env string `json:"env,omitempty"`
	// Kind keeps one kind of service.
	Kind ServiceKind `json:"kind,omitempty"`
}
