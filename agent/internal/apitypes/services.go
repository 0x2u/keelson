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
	// Replicas are the containers of a service that runs several; absent for one that runs one.
	Replicas *ReplicasView `json:"replicas,omitempty"`
	// Gate is "manual" when a deployment waits for an approval.
	Gate string `json:"gate,omitempty"`
	// Approvals is how many people must approve when there is a gate, NoSelfApproval that the one who asked cannot be one.
	Approvals      int  `json:"approvals,omitempty"`
	NoSelfApproval bool `json:"no_self_approval,omitempty"`
	// BuildOn is the server that builds this service when it is not the one that answers (`build.on`): a deployment of a
	// commit is built there, and the image is handed to this server. Empty when this server builds its own.
	BuildOn string `json:"build_on,omitempty"`
	// BuildOnly is true on the server that builds a service it does not run: a deployment of it there builds the image and
	// stops (nothing is activated), so that the image can be exported to the server that runs the service.
	BuildOnly bool `json:"build_only,omitempty"`
	// Job and Database are set for the kinds that have more to show.
	Job      *JobInfo      `json:"job,omitempty"`
	Database *DatabaseInfo `json:"database,omitempty"`
	// Plan is what a deployment of the service does, job by job, as its file says (with the defaults that apply): for the
	// pages that show the pipeline next to how it last ran. Absent for a database and for a job that is not built, which
	// have none.
	Plan *ServicePlan `json:"plan,omitempty"`
	// UpdatedAt is when what serves last changed.
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
}

// ReplicasView is how many containers a service runs, and how each one is.
type ReplicasView struct {
	// Wanted is how many its file asks for: the next deployment makes that many. Items are those of the last one.
	Wanted int           `json:"wanted"`
	Items  []ReplicaView `json:"items"`
}

// ReplicaView is one container of a service that runs several.
type ReplicaView struct {
	Container string       `json:"container"`
	State     ReplicaState `json:"state"`
	// ExitCode is the last one of a replica that is stopped or restarting.
	ExitCode int `json:"exit_code,omitempty"`
}

// ReplicaState says whether a replica serves.
type ReplicaState string

// The states of a replica. Only one that serves gets visitors, unless none does.
const (
	ReplicaServing ReplicaState = "serving"
	// ReplicaFailing: it runs, and its health check or its probe fails.
	ReplicaFailing    ReplicaState = "failing"
	ReplicaRestarting ReplicaState = "restarting"
	ReplicaStopped    ReplicaState = "stopped"
	ReplicaGone       ReplicaState = "gone"
)

// ServicePlan is the pipeline of a service as its file writes it: what builds the version, the steps around it, how the
// new version replaces the old one, where its files go. Lines are of the project's file, for a link to the place to edit.
type ServicePlan struct {
	// Line is where the service starts in the project's file.
	Line int `json:"line"`
	// Image is the repository a container runs, without tag or digest.
	Image string `json:"image,omitempty"`
	// Build is how the agent builds the image from the source; absent when the image comes from a registry.
	Build *BuildPlan `json:"build,omitempty"`
	// Steps make the files of a files service, in order.
	Steps          []StepPlan `json:"steps"`
	BeforeBuild    []StepPlan `json:"before_build"`
	BeforeActivate []StepPlan `json:"before_activate"`
	AfterActivate  []StepPlan `json:"after_activate"`
	// Rollout is how a new version of a container replaces the old one.
	Rollout *RolloutPlan `json:"rollout,omitempty"`
	// Publish are the places the files of a static or files service go.
	Publish []PublishPlan `json:"publish"`
}

// BuildPlan is the build block of a container.
type BuildPlan struct {
	// On is the server that builds when it is not the one that answers.
	On string `json:"on,omitempty"`
	// Preset writes the Dockerfile (nextjs, node, vite, static, python, go, php); otherwise Dockerfile is the file used.
	Preset     string `json:"preset,omitempty"`
	Dockerfile string `json:"dockerfile,omitempty"`
	// Memory, CPUs and Timeout bound the build ("3GiB", 1, "30m"); empty when the server's limits apply.
	Memory  string  `json:"memory,omitempty"`
	CPUs    float64 `json:"cpus,omitempty"`
	Timeout string  `json:"timeout,omitempty"`
	// Network is the build's Docker network ("host" reaches what the server reaches); Database gives it the service's database.
	Network  string `json:"network,omitempty"`
	Database bool   `json:"database,omitempty"`
}

// StepAction is what a step does.
type StepAction string

const (
	StepRun    StepAction = "run"
	StepHost   StepAction = "host"
	StepHTTP   StepAction = "http"
	StepBackup StepAction = "backup"
)

// StepPlan is one step of a recipe: its name, what it does and, in a line, with what (a command, a request, a database).
type StepPlan struct {
	Name   string     `json:"name"`
	Action StepAction `json:"action"`
	Detail string     `json:"detail"`
	Line   int        `json:"line"`
}

// RolloutPlan is the run block of a container, with the defaults that apply.
type RolloutPlan struct {
	// Strategy is switch (blue/green behind the proxy) or replace; Order is a replace's (start_first, stop_first).
	Strategy string `json:"strategy"`
	Order    string `json:"order,omitempty"`
	// Port is where the container listens: "3000", or "host 3000/3001 (PORT)" on the host network.
	Port string `json:"port,omitempty"`
	// Replicas is how many containers a version runs, Balance how the visitors are shared between them (least_conn,
	// round_robin, sticky); both absent for one.
	Replicas int    `json:"replicas,omitempty"`
	Balance  string `json:"balance,omitempty"`
	// Health is the probe in a few words: "GET /api/health", "TCP 5432", "the image's HEALTHCHECK", "none".
	Health string `json:"health,omitempty"`
	// Soak and Drain are a switch's: how long the new version is watched, how long the old one keeps running after.
	Soak  string `json:"soak,omitempty"`
	Drain string `json:"drain,omitempty"`
	// Canary are the shares of the traffic the new version gets in turn.
	Canary []int `json:"canary"`
	// Verify are the pages requested on the new version during the soak.
	Verify []string `json:"verify"`
	// Published are the fixed host ports `run.publish` maps, as written ("127.0.0.1:3140:3140"): a route whose upstream is
	// one of them reaches the service. Absent when it maps none.
	Published []string `json:"published,omitempty"`
}

// PublishPlan is one place the files go.
type PublishPlan struct {
	Target     string   `json:"target"`
	Connection string   `json:"connection,omitempty"`
	To         string   `json:"to,omitempty"`
	From       []string `json:"from"`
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
	// ImageUpdate is how far the agent updates the image by itself (digest, patch or minor); absent without.
	ImageUpdate string `json:"image_update,omitempty"`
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
	// Managed is true for a database on a server of the platform.
	Managed  bool   `json:"managed"`
	Host     string `json:"host,omitempty"`
	Port     int    `json:"port,omitempty"`
	Database string `json:"database,omitempty"`
	User     string `json:"user,omitempty"`
	Version  int    `json:"version,omitempty"`
	// Volume and Path are where a file-based database is: for sqlite a project volume and the file in it, or an absolute
	// path on the server; for a volume database the volume alone.
	Volume string `json:"volume,omitempty"`
	Path   string `json:"path,omitempty"`
	// Services are the container services of the environment that mount the files of a sqlite or volume database: a restore
	// over them stops those that run.
	Services []string `json:"services,omitempty"`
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

// The streams of a container, and the visits of a service among them when they are asked for.
const (
	LogStdout LogStream = "stdout"
	LogStderr LogStream = "stderr"
	LogVisit  LogStream = "visit"
)

// LogShow is what the live log of a service is made of.
type LogShow string

// What a live log shows: what the service writes, the requests the proxy sent it, or both in the order they came.
const (
	LogShowOutput LogShow = "output"
	LogShowVisits LogShow = "visits"
	LogShowAll    LogShow = "all"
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
	// Replica keeps the lines of one container of a service that runs several; those of all of them when absent.
	Replica string `json:"replica,omitempty"`
	// Show adds the visits, or keeps them alone; the output when absent. Visits come from the proxy's access log, without
	// Keelson's own checks and without the query of the address: `status method host/path duration visitor "user agent"`.
	// Asked for either, the stream starts with a `show` event: {show, why}. Without an access log, or a domain of the
	// service, visits end with an error and all is the output, with why.
	Show LogShow `json:"show,omitempty"`
}

// StatsStreamQuery is the query of GET /v2/services/{ref}/stats/stream.
type StatsStreamQuery struct {
	// Replica reads one container of a service that runs several; their sum when absent.
	Replica string `json:"replica,omitempty"`
}

// LogLine is one line of a container's log, or one visit.
type LogLine struct {
	Time   time.Time `json:"time"`
	Stream LogStream `json:"stream"`
	Line   string    `json:"line"`
	// Replica is the container that wrote it, for a service that runs several.
	Replica string `json:"replica,omitempty"`
}

// PastLog is the log of a container of the service that a deployment replaced: the agent copies it before the container,
// and its log with it, is removed.
type PastLog struct {
	ID        string `json:"id"`
	Container string `json:"container"`
	// Version is the image the container ran.
	Version string `json:"version,omitempty"`
	// DeploymentID is the deployment that created the container; absent for a container adopted in place.
	DeploymentID string `json:"deployment_id,omitempty"`
	// EndedAt is when the container was removed.
	EndedAt time.Time `json:"ended_at"`
	// From and To are the times of the first and the last line kept.
	From *time.Time `json:"from,omitempty"`
	To   *time.Time `json:"to,omitempty"`
	// Lines is how many lines are kept, Bytes the room they take on the server, compressed.
	Lines int   `json:"lines"`
	Bytes int64 `json:"bytes"`
	// Truncated says that the oldest lines, or the end of very long ones, were left out.
	Truncated bool `json:"truncated"`
}

// PastLogs is GET /v2/services/{ref}/logs/past: the logs kept of the service, newest first. They stay for
// platform.retention.logs, and at most 50 of them.
type PastLogs struct {
	Items []PastLog `json:"items"`
}

// PastLogQuery is the query of GET /v2/services/{ref}/logs/past/{id}.
type PastLogQuery struct {
	// Q keeps the lines that contain it, whatever the case.
	Q string `json:"q,omitempty"`
	// Stream keeps one stream; both when absent.
	Stream LogStream `json:"stream,omitempty"`
	// Limit is how many lines to answer with at most, the newest that match; 1000 when absent, at most 5000.
	Limit int `json:"limit,omitempty"`
}

// PastLogLines is GET /v2/services/{ref}/logs/past/{id}: lines of one past log, oldest first.
type PastLogLines struct {
	Log   PastLog   `json:"log"`
	Lines []LogLine `json:"lines"`
	// Matched is how many lines of the log match the query: more than Lines holds when the limit (or 4 MiB of text) cut it.
	Matched int `json:"matched"`
}

// LogLevel is how serious a line of a log says it is.
type LogLevel string

// The levels of a line. A line that does not say its own, in a way the agent recognises, has none.
const (
	LogDebug LogLevel = "debug"
	LogInfo  LogLevel = "info"
	LogWarn  LogLevel = "warn"
	LogError LogLevel = "error"
)

// LogSearchQuery is the query of GET /v2/services/{ref}/logs/search.
type LogSearchQuery struct {
	// Q keeps the lines that contain it, whatever the case.
	Q string `json:"q,omitempty"`
	// Stream keeps one stream; both when absent.
	Stream LogStream `json:"stream,omitempty"`
	// Level keeps the lines that say they are at least this serious.
	Level LogLevel `json:"level,omitempty"`
	// Since and Until keep the lines written from one to the other.
	Since *time.Time `json:"since,omitempty"`
	Until *time.Time `json:"until,omitempty"`
	// Limit is how many lines to answer with at most, the newest that match; 500 when absent, at most 2000.
	Limit int `json:"limit,omitempty"`
}

// LogHit is a line that a search found.
type LogHit struct {
	LogLine
	Level LogLevel `json:"level,omitempty"`
	// Log is the past log it is in; absent for the container that serves.
	Log string `json:"log,omitempty"`
}

// LogSearch is GET /v2/services/{ref}/logs/search: what matches in the log of the container that serves and in every past
// log kept of the service.
type LogSearch struct {
	// Lines are newest first, and within 4 MiB of text.
	Lines []LogHit `json:"lines"`
	// Logs is how many logs were read, Of how many there are.
	Logs int `json:"logs"`
	Of   int `json:"of"`
	// More says that older lines may match: the limit was reached, or the time a search may take.
	More bool `json:"more"`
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
