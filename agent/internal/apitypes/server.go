package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

// Health is the answer of the unauthenticated liveness probe: the agent runs and its API answers.
type Health struct {
	OK bool `json:"ok"`
}

// EnrollRequest is the body of POST /v2/enroll: the one-time code the operator generated on the server.
type EnrollRequest struct {
	Code string `json:"code"`
}

// EnrollResponse hands a dashboard the credentials it connects with. It is the one answer that carries secrets, once, to
// the holder of a valid one-time code; the code is then spent.
type EnrollResponse struct {
	// CAPEM is the certificate authority that signs the agent's clients.
	CAPEM string `json:"ca_pem"`
	// ClientCertPEM and ClientKeyPEM are the client certificate and key for mutual TLS.
	ClientCertPEM string `json:"client_cert_pem"`
	ClientKeyPEM  string `json:"client_key_pem"`
	// Token is the bearer token for reads.
	Token string `json:"token"`
	// DeploySecret signs the writes.
	DeploySecret string `json:"deploy_secret"`
}

// ServerInfo is what GET /v2/info says about the agent.
type ServerInfo struct {
	// Name is the server's name in project files (server.yaml, or the hostname).
	Name string `json:"name"`
	// Version is the agent's release.
	Version string `json:"version"`
	// API is the API version this agent speaks: "v2".
	API string `json:"api"`
	// Schema is the schema of the files this agent reads (model.SchemaVersion).
	Schema int `json:"schema"`
	// ReadOnly is true when the agent has no engine to act with: every write is refused.
	ReadOnly  bool      `json:"read_only"`
	StartedAt time.Time `json:"started_at"`
	// ConfigHash is the hash of the server file in force; the dashboard compares it to what it holds.
	ConfigHash string `json:"config_hash"`
	// Labels are what the server announces about itself (platform.labels: arch, os...).
	Labels map[string]string `json:"labels"`
	// LastEventSeq is the sequence number of the newest event of the stream: a client that read its snapshots now resumes
	// from it.
	LastEventSeq int64 `json:"last_event_seq"`
	// Certificates is when the agent's TLS certificates end; absent for an agent that serves none (it connects out).
	Certificates *CertificateExpiry `json:"certificates,omitempty"`
}

// System is GET /v2/system: the machine, the engine, the build capacity and what the agent keeps. A part the agent could
// not read is absent.
type System struct {
	// Time is the agent's clock when it answered.
	Time time.Time    `json:"time"`
	Host sysinfo.Host `json:"host"`
	// OS and Arch are the engine's own platform, normalised ("linux"; "amd64" or "arm64"); absent when unknown.
	OS     string      `json:"os,omitempty"`
	Arch   string      `json:"arch,omitempty"`
	Engine *EngineInfo `json:"engine,omitempty"`
	// EngineError is set instead of Engine when Docker did not answer.
	EngineError string  `json:"engine_error,omitempty"`
	Build       Build   `json:"build"`
	Storage     Storage `json:"storage"`
}

// EngineInfo describes the Docker engine.
type EngineInfo struct {
	Name       string `json:"name"`
	Version    string `json:"version"`
	OS         string `json:"os"`
	CPUs       int    `json:"cpus"`
	MemTotal   int64  `json:"mem_total"`
	RootDir    string `json:"root_dir"`
	Containers int    `json:"containers"`
	Running    int    `json:"running"`
	Images     int    `json:"images"`
}

// Build is the build capacity of the server and how busy it is. The queue is shared by the deployments that build and by
// the build steps of other pipelines.
type Build struct {
	// Parallel is how many builds run at once (platform.builds.parallel).
	Parallel int `json:"parallel"`
	// QueueCapacity is how many builds may wait before a new one is refused with CodeBusy (platform.builds.queue).
	QueueCapacity int `json:"queue_capacity"`
	// Running and Queued are the builds going and waiting now.
	Running int `json:"running"`
	Queued  int `json:"queued"`
	// Limits are what the server accepts to build for others.
	Limits BuildLimits `json:"limits"`
}

// BuildLimits are the ceilings of a build, platform.build_limits with its defaults applied. A request above one is
// refused, never clamped.
type BuildLimits struct {
	// MemoryBytes is 0 when there is no ceiling.
	MemoryBytes    int64    `json:"memory_bytes"`
	CPUs           float64  `json:"cpus"`
	TimeoutSeconds int64    `json:"timeout_seconds"`
	MaxSourceBytes int64    `json:"max_source_bytes"`
	SourceHosts    []string `json:"source_hosts"`
	HostNetwork    bool     `json:"host_network"`
	// KeepImages is how many built images of a service are kept before the oldest are pruned.
	KeepImages int `json:"keep_images"`
}

// Storage is what the agent keeps on the server and how long: the retention in force and the room the history takes.
type Storage struct {
	Retention Retention `json:"retention"`
	// DatabaseBytes is the size of the agent's own database file.
	DatabaseBytes int64 `json:"database_bytes"`
	// Tables are the tables of the database, largest first.
	Tables []store.TableSize `json:"tables"`
	// ArtifactsBytes is the room the versions of static and files services and the staged artifacts take.
	ArtifactsBytes int64 `json:"artifacts_bytes"`
}

// Retention is platform.retention with its defaults applied: nothing is kept forever.
type Retention struct {
	// Deployments is how many deployments are kept per service of an environment.
	Deployments      int   `json:"deployments"`
	LogsSeconds      int64 `json:"logs_seconds"`
	ArtifactsSeconds int64 `json:"artifacts_seconds"`
	StatsSeconds     int64 `json:"stats_seconds"`
	// BuildCacheBytes is the limit the build cache is pruned to; absent when nothing prunes it.
	BuildCacheBytes int64 `json:"build_cache_bytes,omitempty"`
}

// DiskUsage is GET /v2/system/disk: the engine's accounting of the disk it uses, in bytes.
type DiskUsage struct {
	Images     ImagesUsage     `json:"images"`
	Containers ContainersUsage `json:"containers"`
	Volumes    VolumesUsage    `json:"volumes"`
	BuildCache BuildCacheUsage `json:"build_cache"`
	// Cleanup is what POST /v2/system/cleanup can remove; absent from an agent that cannot clean up.
	Cleanup *CleanupPlan `json:"cleanup,omitempty"`
}

// CleanupPlan is what a clean up would remove now, besides the build cache (BuildCache.Reclaimable).
type CleanupPlan struct {
	// Images are those Keelson built that no container uses and no service keeps to run or to roll back to.
	Images     []UnusedImage `json:"images"`
	ImageBytes int64         `json:"image_bytes"`
}

// CleanupRequest is the body of POST /v2/system/cleanup: what to remove.
type CleanupRequest struct {
	// Images are ids from the plan that was shown; one that is needed again since then stays.
	Images []string `json:"images,omitempty"`
	// BuildCache removes the engine's build cache, also that of builds made by hand.
	BuildCache bool `json:"build_cache,omitempty"`
}

// CleanupResult is what a clean up removed.
type CleanupResult struct {
	Images          int   `json:"images"`
	ImageBytes      int64 `json:"image_bytes"`
	BuildCacheBytes int64 `json:"build_cache_bytes"`
	// Error says what could not be removed, when something else was.
	Error string `json:"error,omitempty"`
}

// ImagesUsage is the room images take.
type ImagesUsage struct {
	Count  int `json:"count"`
	Unused int `json:"unused"`
	// Size counts shared layers once.
	Size int64 `json:"size"`
	// Reclaimable is the sum of the unused images' own sizes: removing all of them frees at least that much.
	Reclaimable int64 `json:"reclaimable"`
	// Largest are the biggest unused images, biggest first.
	Largest []UnusedImage `json:"largest"`
}

// UnusedImage is an image no container uses.
type UnusedImage struct {
	ID string `json:"id"`
	// Tags is empty for a dangling image.
	Tags    []string  `json:"tags"`
	Created time.Time `json:"created"`
	// Size is what removing it frees: its size without the layers other images share.
	Size int64 `json:"size"`
}

// ContainersUsage is the room the writable layers of containers take.
type ContainersUsage struct {
	Count int   `json:"count"`
	Size  int64 `json:"size"`
}

// VolumesUsage is the room volumes take.
type VolumesUsage struct {
	Count  int   `json:"count"`
	Unused int   `json:"unused"`
	Size   int64 `json:"size"`
}

// BuildCacheUsage is the room the build cache takes.
type BuildCacheUsage struct {
	Count       int   `json:"count"`
	Size        int64 `json:"size"`
	Reclaimable int64 `json:"reclaimable"`
}

// HostHistoryQuery is the query of the host's history.
type HostHistoryQuery struct {
	// Range is how far back to look; 24h when absent.
	Range HistoryRange `json:"range,omitempty"`
}

// HistoryRange is a window of a history.
type HistoryRange string

// The windows of a history.
const (
	Range24h HistoryRange = "24h"
	Range7d  HistoryRange = "7d"
	Range30d HistoryRange = "30d"
)

// HostHistory is GET /v2/system/history: the host's load, memory and disk over time.
type HostHistory struct {
	// CPUs is how many CPUs the machine has: a load reads against it.
	CPUs int `json:"cpus"`
	// StepSeconds is the width of a point.
	StepSeconds int64 `json:"step_seconds"`
	// Points are oldest first.
	Points []store.HostPoint `json:"points"`
	// DiskForecast says when the disk is full if it keeps filling as it did over the last week; absent when it does not
	// fill, when that is more than 90 days away, or before two days were measured.
	DiskForecast *store.DiskForecast `json:"disk_forecast,omitempty"`
}

// Capabilities is GET /v2/capabilities: everything the model can express and what the agent runs today. The dashboard builds
// its menus from it: implemented entries are offered, reserved ones are shown as planned.
type Capabilities struct {
	Capabilities    []model.Capability     `json:"capabilities"`
	ConnectionTypes []model.ConnectionType `json:"connection_types"`
	// Events are the events a notification channel can be told about.
	Events []string `json:"events"`
}
