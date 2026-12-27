package apitypes

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ProjectSummary is one line of the list of projects.
type ProjectSummary struct {
	Name    string `json:"name"`
	Enabled bool   `json:"enabled"`
	// Repo is source.repo, empty when the project has no repository.
	Repo string `json:"repo,omitempty"`
	// Hash is the hash of the project file on disk, AppliedHash of the one in force; they differ while the file on disk is
	// refused (Error says why) and for a moment during a change. The dashboard compares Hash across servers to spot drift.
	Hash        string    `json:"hash"`
	AppliedHash string    `json:"applied_hash"`
	ModifiedAt  time.Time `json:"modified_at"`
	// Environments are the names of the declared environments.
	Environments []string `json:"environments"`
	// Services counts the services of the project.
	Services int `json:"services"`
	// State is the worst state among the services of this server: down, then degraded, blocked, stale, live.
	State ServiceState `json:"state"`
	// Stale counts the instances that need a redeployment because a secret or a connection they use changed.
	Stale int `json:"stale"`
	// Error is why the file on disk is not in force, with the file and the line; empty when it is.
	Error string `json:"error,omitempty"`
}

// ProjectView is GET /v2/projects/{project}: everything the dashboard shows on a project's page, computed from the file and
// from what runs. The file itself is ConfigDocument.
type ProjectView struct {
	Name    string `json:"name"`
	Enabled bool   `json:"enabled"`
	// Source says where the code comes from; absent when the project declares none.
	Source *SourceView `json:"source,omitempty"`
	// Environments are the declared ones and the instances generated from a template (previews), by name.
	Environments []Environment `json:"environments"`
	// Services are the instances of this server: one per service and environment that applies to it.
	Services      []ServiceView      `json:"services"`
	Routes        []RouteView        `json:"routes"`
	Notifications *NotificationsView `json:"notifications,omitempty"`
	// Secrets are the names the project declares; their values are write-only (see SecretInfo).
	Secrets []string `json:"secrets"`
	// Volumes are the named volumes of the project's resources.
	Volumes []string `json:"volumes"`
	// Uses are the connections and databases of the whole project.
	Uses        []UseView `json:"uses"`
	Hash        string    `json:"hash"`
	AppliedHash string    `json:"applied_hash"`
	ModifiedAt  time.Time `json:"modified_at"`
	// Issues are the problems and warnings of the file on disk.
	Issues []model.Issue `json:"issues"`
	// Error is why the file on disk is not in force; empty when it is.
	Error string `json:"error,omitempty"`
}

// ProjectReview is GET /v2/projects/{project}/review.
type ProjectReview struct {
	// Items are what a review of the file in force finds, the warnings first; empty when it finds nothing.
	Items []model.ReviewItem `json:"items"`
}

// SourceView is where a project's code comes from.
type SourceView struct {
	Provider string `json:"provider,omitempty"`
	// Repo is "owner/name" on the provider.
	Repo   string `json:"repo,omitempty"`
	Branch string `json:"branch,omitempty"`
	// Dir is a checkout kept on the server.
	Dir   string   `json:"dir,omitempty"`
	Hosts []string `json:"hosts"`
}

// EnvKind says where an environment comes from.
type EnvKind string

// The kinds of environment.
const (
	// EnvDeclared is an environment of the project file.
	EnvDeclared EnvKind = "declared"
	// EnvTemplate is a declared environment that generates others (per: pull_request): it holds no service of its own.
	EnvTemplate EnvKind = "template"
	// EnvInstance is an environment generated from a template, kept in the agent's database and not in a file.
	EnvInstance EnvKind = "instance"
)

// Environment is one environment of a project: declared in its file, a template, or an instance generated from a template.
type Environment struct {
	// Name is "production", "staging", "pr-12".
	Name string  `json:"name"`
	Kind EnvKind `json:"kind"`
	// Server is the server the environment lives on; empty is the server that holds the file.
	Server  string `json:"server,omitempty"`
	Enabled bool   `json:"enabled"`
	// From is the environment this one copies.
	From string `json:"from,omitempty"`
	// Per is what generates instances of a template: "pull_request".
	Per string `json:"per,omitempty"`
	// TTLSeconds and Max bound the instances of a template: how long one lives without a deployment, and how many there are.
	TTLSeconds *int64 `json:"ttl_seconds,omitempty"`
	Max        *int   `json:"max,omitempty"`
	// Gate is "manual" when a deployment to the environment waits for an approval.
	Gate string `json:"gate,omitempty"`
	// Approvals is how many people must approve when there is a gate, NoSelfApproval that the one who asked cannot be one.
	Approvals      int  `json:"approvals,omitempty"`
	NoSelfApproval bool `json:"no_self_approval,omitempty"`
	// Template is the template an instance was generated from, Key what generated it (the pull request number).
	Template string `json:"template,omitempty"`
	Key      string `json:"key,omitempty"`
	// Domain is the host an instance was last deployed under.
	Domain string `json:"domain,omitempty"`
	// Version is the version of the latest deployment requested for the instance.
	Version      string     `json:"version,omitempty"`
	DeploymentID string     `json:"deployment_id,omitempty"`
	CreatedAt    *time.Time `json:"created_at,omitempty"`
	UpdatedAt    *time.Time `json:"updated_at,omitempty"`
	// ExpiresAt is when an instance is removed if nothing renews it.
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	// Services are the names of the services the environment has; for a template, those a preview made from it deploys.
	Services []string `json:"services"`
	// Hosts are the hostnames the environment's routes answer to.
	Hosts []string `json:"hosts"`
	// State is the worst state among the services of the environment on this server.
	State ServiceState `json:"state"`
}

// EnvironmentPut is the body of PUT /v2/projects/{project}/environments/{pr}: create the instance of a template for a pull
// request, or deploy a new version into it, which also renews its lifetime.
type EnvironmentPut struct {
	// Template is the declared environment (per: pull_request) to generate from. Absent when the project has one.
	Template string `json:"template,omitempty"`
	// Services say which version to deploy: every service the template lists, and the same version for all of them. Each
	// request names exactly one of version, tag, digest or sha.
	Services map[string]DeployRequest `json:"services"`
}

// EnvironmentResult is the answer of PUT /v2/projects/{project}/environments/{pr}.
type EnvironmentResult struct {
	Environment
	// Created is true when the instance did not exist.
	Created bool `json:"created"`
	// Deployments are the deployments the request started, one per service.
	Deployments []DeploymentSummary `json:"deployments"`
}

// RouteView is a route of a project as the proxy will serve it.
type RouteView struct {
	// Env is the environment the route belongs to.
	Env   string   `json:"env"`
	Hosts []string `json:"hosts"`
	// To are the services that answer: one, or an ordered list of static and files services (the first that has the file
	// answers). Empty for a redirect or an upstream.
	To    []string       `json:"to"`
	Paths []PathRuleView `json:"paths"`
	// Upstream is the address of a route that proxies to something that is not a service.
	Upstream string `json:"upstream,omitempty"`
	// Redirect is set on a route that answers with a redirect.
	Redirect *RedirectView     `json:"redirect,omitempty"`
	Headers  map[string]string `json:"headers"`
	// Certificate is the name of the certificate of platform.proxy.certificates the route serves.
	Certificate string `json:"certificate,omitempty"`
	// Allow restricts the route to these IP addresses or ranges.
	Allow []string `json:"allow"`
	// BasicAuth is set on a route that asks for a password.
	BasicAuth *BasicAuthView `json:"basic_auth,omitempty"`
}

// BasicAuthView is who a protected route lets in: names only, never a password.
type BasicAuthView struct {
	Users []string `json:"users"`
	// Except are the path prefixes left open.
	Except []string `json:"except"`
}

// PathRuleView sends one path prefix of a route to services.
type PathRuleView struct {
	Path string   `json:"path"`
	To   []string `json:"to"`
}

// RedirectView is a redirect answer.
type RedirectView struct {
	To   string `json:"to"`
	Code int    `json:"code"`
}

// NotificationsView is the notification overrides of a project.
type NotificationsView struct {
	// Channels are connections ("telegram/ops"); empty means the server's.
	Channels []string `json:"channels"`
	// Events are the events the project is told about; empty means the server's.
	Events []string `json:"events"`
}

// UseView is one `uses` entry: what a project or service takes from outside its own definition.
type UseView struct {
	// Connection is a "<type>/<name>" connection, Database a database service of the project, Service one of its
	// containers; exactly one is set.
	Connection string `json:"connection,omitempty"`
	Database   string `json:"database,omitempty"`
	Service    string `json:"service,omitempty"`
	// Env maps a field of the connection, or of the address of the service, to the variable it becomes; empty means the type's default names.
	Env map[string]string `json:"env,omitempty"`
	// Variable is the variable that receives the URL of a database or a service.
	Variable string `json:"variable,omitempty"`
}

// VolumePolicy is what a project deletion does with the project's named volumes. The caller chooses explicitly.
type VolumePolicy string

// The volume policies.
const (
	VolumesKeep   VolumePolicy = "keep"
	VolumesDelete VolumePolicy = "delete"
)

// DeleteProjectQuery is the query of DELETE /v2/projects/{project}. Volumes has no default: data is never deleted by
// omission.
type DeleteProjectQuery struct {
	Volumes VolumePolicy `json:"volumes"`
	Comment string       `json:"comment,omitempty"`
}

// ProjectDeleted is the answer of DELETE /v2/projects/{project}.
type ProjectDeleted struct {
	// Stopped are the instances the agent stopped and removed.
	Stopped []model.Ref `json:"stopped"`
	// Volumes are the volumes of the project, with what was done to them in VolumePolicy: with delete, those deleted.
	Volumes      []string     `json:"volumes"`
	VolumePolicy VolumePolicy `json:"volume_policy"`
	// VolumesLeft are those that were to be deleted and are still there: something else on the server uses them.
	VolumesLeft []string `json:"volumes_left,omitempty"`
}
