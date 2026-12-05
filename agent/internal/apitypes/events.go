package apitypes

import (
	"encoding/json"
	"reflect"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// EventType names a kind of event of the server's stream.
type EventType string

// The events of the stream. Each one's data is the type EventPayloads gives; the stream says what changed, and a client
// re-reads the object it shows (the snapshots carry an ETag, so an unchanged one costs a 304).
const (
	// EventResync: the client's position is older than what the agent keeps (or the agent restarted): re-read everything.
	EventResync EventType = "resync"
	// EventDeploymentCreated: a deployment was created.
	EventDeploymentCreated EventType = "deployment.created"
	// EventDeploymentUpdated: a deployment changed status or step, or its roll out moved.
	EventDeploymentUpdated EventType = "deployment.updated"
	// EventDeploymentFinished: a deployment reached a final status.
	EventDeploymentFinished EventType = "deployment.finished"
	// EventServiceState: the state of a service changed.
	EventServiceState EventType = "service.state"
	// EventEnvironmentUpdated: an environment instance was created or deployed into.
	EventEnvironmentUpdated EventType = "environment.updated"
	// EventEnvironmentRemoved: an environment instance was removed.
	EventEnvironmentRemoved EventType = "environment.removed"
	// EventConfigChanged: a configuration file changed.
	EventConfigChanged EventType = "config.changed"
	// EventSecretsChanged: secrets of a scope changed (names only).
	EventSecretsChanged EventType = "secrets.changed"
	// EventConnectionChanged: the secrets of a connection changed or it was deleted.
	EventConnectionChanged EventType = "connection.changed"
	// EventJobRun: a run of a job started or ended.
	EventJobRun EventType = "job.run"
	// EventProxyDrift: the proxy's live configuration stopped or started matching what the agent generates.
	EventProxyDrift EventType = "proxy.drift"
)

// ServerEvent is one frame of GET /v2/events. Seq orders the stream and is the SSE id: a client resumes with Last-Event-ID.
type ServerEvent struct {
	Seq  int64     `json:"seq"`
	Time time.Time `json:"time"`
	Type EventType `json:"type"`
	// Ref is the service the event is about; every field is empty for an event about a project (only Project set) or about
	// the server.
	model.Ref
	DeploymentID string `json:"deployment_id,omitempty"`
	// Data is the payload of the type (EventPayloads in Go, ServerEventData in TypeScript); absent for resync.
	Data json.RawMessage `json:"data,omitempty"`
}

// EventsQuery is the query of GET /v2/events. The filters keep the events about one project, service or environment; the
// events about the server always come.
type EventsQuery struct {
	// After resumes after this sequence number, for a client that cannot set Last-Event-ID.
	After   int64  `json:"after,omitempty"`
	Project string `json:"project,omitempty"`
	Service string `json:"service,omitempty"`
	Env     string `json:"env,omitempty"`
}

// EventPayloads is the type of the data of each event.
var EventPayloads = map[EventType]reflect.Type{
	EventResync:             nil,
	EventDeploymentCreated:  reflect.TypeFor[DeploymentSummary](),
	EventDeploymentUpdated:  reflect.TypeFor[DeploymentSummary](),
	EventDeploymentFinished: reflect.TypeFor[DeploymentSummary](),
	EventServiceState:       reflect.TypeFor[ServiceStateChange](),
	EventEnvironmentUpdated: reflect.TypeFor[Environment](),
	EventEnvironmentRemoved: reflect.TypeFor[EnvironmentRemoved](),
	EventConfigChanged:      reflect.TypeFor[ConfigChange](),
	EventSecretsChanged:     reflect.TypeFor[SecretsChanged](),
	EventConnectionChanged:  reflect.TypeFor[ConnectionChanged](),
	EventJobRun:             reflect.TypeFor[JobRun](),
	EventProxyDrift:         reflect.TypeFor[ProxyDrift](),
}

// ServiceStateChange is the data of EventServiceState.
type ServiceStateChange struct {
	State    ServiceState `json:"state"`
	Previous ServiceState `json:"previous"`
	// Version is what serves now.
	Version string `json:"version,omitempty"`
}

// EnvironmentRemoved is the data of EventEnvironmentRemoved.
type EnvironmentRemoved struct {
	Project string `json:"project"`
	Name    string `json:"name"`
}

// ConfigChange is the data of EventConfigChanged.
type ConfigChange struct {
	// Project is the project whose file changed; absent for the server's.
	Project string       `json:"project,omitempty"`
	Hash    string       `json:"hash"`
	Source  ConfigSource `json:"source"`
}

// SecretsChanged is the data of EventSecretsChanged: names only, never values.
type SecretsChanged struct {
	Scope   string   `json:"scope"`
	Changed []string `json:"changed"`
	Removed []string `json:"removed"`
}

// ConnectionChanged is the data of EventConnectionChanged.
type ConnectionChanged struct {
	// Name is "<type>/<name>".
	Name    string `json:"name"`
	Deleted bool   `json:"deleted"`
}

// ProxyDrift is the data of EventProxyDrift.
type ProxyDrift struct {
	InSync bool `json:"in_sync"`
}
