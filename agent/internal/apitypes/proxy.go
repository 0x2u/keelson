package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// RouteKind is what a route of the proxy serves.
type RouteKind string

// The kinds of proxy route.
const (
	// RouteService proxies to a container service.
	RouteService RouteKind = "service"
	// RouteFiles serves the files of static and files services.
	RouteFiles RouteKind = "files"
	// RouteRedirect answers with a redirect.
	RouteRedirect RouteKind = "redirect"
	// RouteUpstream proxies to an address that is not a service.
	RouteUpstream RouteKind = "upstream"
)

// ProxyView is GET /v2/server/proxy: what is exposed, where it goes, and whether the proxy serves what the agent generates.
type ProxyView struct {
	// Type is the proxy: "caddy".
	Type string `json:"type"`
	// Admin is the address of the proxy's admin API.
	Admin string `json:"admin"`
	// InSync is whether the live configuration is the one the agent generates; absent when the proxy could not be read
	// (LiveError says why). A false value is drift: somebody changed the proxy by hand.
	InSync    *bool  `json:"in_sync,omitempty"`
	LiveError string `json:"live_error,omitempty"`
	// Generated is the whole configuration the agent loads, as JSON. The paths of certificate key files are replaced by the
	// name of the certificate.
	Generated string `json:"generated"`
	// Routes are the hosts the proxy answers to.
	Routes []ProxyRoute `json:"routes"`
	// Unrouted are the services that declare a port and have no route yet.
	Unrouted []Unrouted `json:"unrouted"`
}

// ProxyRoute is one route of the proxy.
type ProxyRoute struct {
	Kind  RouteKind `json:"kind"`
	Hosts []string  `json:"hosts"`
	// Service is the service that answers; absent for a redirect and an upstream.
	Service *model.Ref `json:"service,omitempty"`
	// Target says where the traffic goes: "host:port" of the container, the redirect as "308 https://...", the upstream
	// address, the root of the files.
	Target string `json:"target"`
	// Version is the version that serves behind the route; absent for a redirect and an upstream.
	Version string `json:"version,omitempty"`
	// Running is false when the route is up but what it serves is not running.
	Running   bool       `json:"running"`
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
	// Protected is true when the route asks for a password (`access.basic_auth`).
	Protected bool `json:"protected,omitempty"`
	// Closed says why a protected route lets nobody in (a password without a value); absent when it serves.
	Closed string `json:"closed,omitempty"`
}

// Unrouted is a service that is meant to be reached through the proxy and is not.
type Unrouted struct {
	model.Ref
	Reason string `json:"reason"`
}

// Observed is a container on the server that Keelson shows and does not manage (server.yaml `observed`).
type Observed struct {
	Container string    `json:"container"`
	Image     string    `json:"image"`
	State     string    `json:"state"`
	Status    string    `json:"status"`
	Created   time.Time `json:"created"`
	Ports     []Port    `json:"ports"`
	// Volumes are the mounts, as "source:destination[:mode]".
	Volumes []string `json:"volumes"`
	Network string   `json:"network,omitempty"`
	Restart string   `json:"restart,omitempty"`
	// Adoptable is true when adopt can write a service for it; Reason says why not.
	Adoptable bool   `json:"adoptable"`
	Reason    string `json:"reason,omitempty"`
}

// Port is a port of a container.
type Port struct {
	IP          string `json:"ip,omitempty"`
	PrivatePort int    `json:"private_port"`
	PublicPort  int    `json:"public_port,omitempty"`
	Type        string `json:"type"`
}

// AdoptRequest is the body of POST /v2/server/observed/{container}/adopt: write a container service into a project from the
// real state of the container. The observation then disappears.
type AdoptRequest struct {
	// Ref is the service to create. The project is created when it does not exist; the environment is production when absent.
	Ref model.Ref `json:"ref"`
	// BaseHash is the hash of the project file the service is added to, absent when the project is new.
	BaseHash string `json:"base_hash,omitempty"`
	Comment  string `json:"comment,omitempty"`
}

// AdoptResult is the answer of an adoption.
type AdoptResult struct {
	model.Ref
	// Hash and Content are the project file after the adoption.
	Hash    string `json:"hash"`
	Content string `json:"content"`
	// Issues are the warnings of the new file.
	Issues []model.Issue `json:"issues"`
}

// ProxyStatus is GET /v2/server/proxy/status: whether this server can serve routes, and whether Keelson started the Caddy
// that does. It answers on a server that has no proxy yet, which GET /v2/server/proxy does not.
type ProxyStatus struct {
	// Configured is whether the server file has a platform.proxy section: the agent drives a proxy.
	Configured bool `json:"configured"`
	// Admin is the address of the proxy's admin API, the configured one or the default.
	Admin string `json:"admin"`
	// Answering is whether the admin API answers now.
	Answering bool `json:"answering"`
	// Managed is whether the Caddy is a container the agent started and owns (Container says its state), as opposed to a
	// Caddy somebody else runs.
	Managed bool `json:"managed"`
	// Container is the container the agent owns; absent when there is none.
	Container *ProxyContainer `json:"container,omitempty"`
}

// ProxyContainer is the Caddy container the agent owns.
type ProxyContainer struct {
	Name  string `json:"name"`
	Image string `json:"image"`
	// State is the engine's: "running", "restarting", "exited", "created".
	State string `json:"state"`
}

// ProxyEnableOutcome is what enabling the proxy did.
type ProxyEnableOutcome string

// The outcomes of POST /v2/server/proxy/enable.
const (
	// ProxyEnabled: the agent started a Caddy and the proxy is configured.
	ProxyEnabled ProxyEnableOutcome = "enabled"
	// ProxyRepaired: the agent's Caddy container existed and was not running; it runs again.
	ProxyRepaired ProxyEnableOutcome = "repaired"
	// ProxyAlready: nothing had to be done.
	ProxyAlready ProxyEnableOutcome = "already_enabled"
	// ProxyConfigured: a Caddy that Keelson does not own already answers on the admin address; it was left as it is and
	// the agent was only told to drive it.
	ProxyConfigured ProxyEnableOutcome = "configured"
)

// ProxyEnableResult is the answer of POST /v2/server/proxy/enable. The request has no body.
type ProxyEnableResult struct {
	Outcome ProxyEnableOutcome `json:"outcome"`
	// Managed is whether the Caddy is the container the agent owns.
	Managed bool `json:"managed"`
	// Container and Image are the agent's Caddy; absent when somebody else's Caddy serves.
	Container string `json:"container,omitempty"`
	Image     string `json:"image,omitempty"`
	// ConfigWritten is whether platform.proxy was added to the server file by this request.
	ConfigWritten bool `json:"config_written"`
	// InSync is whether the proxy serves exactly what the agent generates now.
	InSync bool `json:"in_sync"`
	// Message says in one sentence what happened.
	Message string `json:"message"`
}
