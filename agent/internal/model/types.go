package model

import "gopkg.in/yaml.v3"

// The structs of this package are the schema. The YAML library is told nothing about which keys are allowed: the loader
// walks a document next to these types and reports every key they do not have, and every key tagged `reserved:"name"`
// as planned (see capabilities.go). A field tagged `reserved` is never used by the agent: its type only keeps the name
// and the shape free.
//
// Identifiers of the model: "project", "project/service", "project/service@environment". A name never changes (renaming
// is creating).

// SchemaVersion is the only schema this package reads. Every file starts with `schema: 2`.
const SchemaVersion = 2

// Document kinds.
const (
	DocServer  = "server"
	DocProject = "project"
)

// Meta is what every object may carry: free labels and annotations, never interpreted.
type Meta struct {
	Labels      map[string]string `yaml:"labels"`
	Annotations map[string]string `yaml:"annotations"`
}

// ---- server -------------------------------------------------------------------------------------------------------

// Server is the file of a machine (server.yaml): its platform, its channels, the non-secret half of its connections.
type Server struct {
	Schema int    `yaml:"schema"`
	Doc    string `yaml:"kind"`
	// Name is how the server is called in project files and in messages. Default: the hostname.
	Name string `yaml:"server"`
	Meta `yaml:",inline"`

	Platform *Platform `yaml:"platform"`
	// Connections maps "<type>/<name>" to the non-secret half of a connection; the secret half is write-only on the server.
	Connections map[string]*ConnectionDef `yaml:"connections"`
	// Registries are the connections of type registry the agent pulls private images with.
	Registries    []string             `yaml:"registries"`
	Notifications *ServerNotifications `yaml:"notifications"`
	// Observed are containers that are visible but not managed; `adopt` turns one into a container service.
	Observed []ObservedRef `yaml:"observed"`

	Targets *yaml.Node `yaml:"targets" reserved:"server.targets"`

	node *yaml.Node
}

// Platform is what belongs to the machine and not to a project.
type Platform struct {
	Proxy       *ProxyPlatform    `yaml:"proxy"`
	Postgres    *PostgresPlatform `yaml:"postgres"`
	MySQL       *MySQLPlatform    `yaml:"mysql"`
	BuildLimits *BuildLimits      `yaml:"build_limits"`
	Builds      *BuildsPlatform   `yaml:"builds"`
	// Labels are what this server announces about itself (arch, os...).
	Labels map[string]string `yaml:"labels"`
	// Allow are the privileges this server grants to project files. Closed list: host_steps, docker_privileged,
	// docker_socket, docker_host_namespaces.
	Allow     []string   `yaml:"allow"`
	Retention *Retention `yaml:"retention"`
	// ImageScan looks for known vulnerabilities in the images that run on the server. Off without it.
	ImageScan *ImageScan `yaml:"image_scan"`
	// ImageUpdates looks in the registries for updates of the images that run on the server. Off without it.
	ImageUpdates *ImageUpdates `yaml:"image_updates"`
	// Backups are what the backups of this server's databases take when their own section does not say.
	Backups *BackupDefaults `yaml:"backups"`
	// Runtime is the kind of target the server drives. Only docker.
	Runtime string     `yaml:"runtime"`
	Events  *yaml.Node `yaml:"events" reserved:"platform.events"`
}

// Privileges a server can grant (Platform.Allow).
const (
	AllowHostSteps       = "host_steps"
	AllowDockerPrivilege = "docker_privileged"
	AllowDockerSocket    = "docker_socket"
	AllowDockerHostNS    = "docker_host_namespaces"
)

// ProxyPlatform configures the reverse proxy (Caddy).
type ProxyPlatform struct {
	Type           string        `yaml:"type"`
	Admin          string        `yaml:"admin"`
	ACMEEmail      string        `yaml:"acme_email"`
	TLS            string        `yaml:"tls"`
	AccessLog      string        `yaml:"access_log"`
	TrustedProxies []string      `yaml:"trusted_proxies"`
	ClientIPHeader string        `yaml:"client_ip_header"`
	Certificates   []Certificate `yaml:"certificates"`
}

// Certificate is a certificate and key the proxy serves as they are.
type Certificate struct {
	Name     string `yaml:"name"`
	CertFile string `yaml:"cert_file"`
	KeyFile  string `yaml:"key_file"`
}

// PostgresPlatform tunes the shared PostgreSQL of the server.
type PostgresPlatform struct {
	Version *int  `yaml:"version"`
	Port    *int  `yaml:"port"`
	Memory  *Size `yaml:"memory"`
}

// MySQLPlatform tunes the shared MySQL of the server.
type MySQLPlatform struct {
	Port   *int  `yaml:"port"`
	Memory *Size `yaml:"memory"`
}

// NoBackupKey is why a backup that no key can read is not made.
const NoBackupKey = "backups have no key, so every one fails: they are only kept encrypted. Add an age public key to `recipients`, or to platform.backups.recipients of the server for all its databases"

// BackupDefaults are the keys and destinations of a database whose `backups` names none, and of the backups of the server
// itself.
type BackupDefaults struct {
	Recipients   []string      `yaml:"recipients"`
	Destinations []Destination `yaml:"destinations"`
	// Server saves the server itself on a schedule: its file, its projects and its secrets. Off without it.
	Server *ServerBackups `yaml:"server"`
}

// ServerBackups schedule and keep copies of what the server is made of, to put it back on another machine. They go to the
// destinations of platform.backups, encrypted to its keys.
type ServerBackups struct {
	Schedule string `yaml:"schedule"`
	Timezone string `yaml:"timezone"`
	// Keep is how many of the newest stay (default 14).
	Keep *int `yaml:"keep"`
}

// BuildLimits are what the server accepts to build for other servers.
type BuildLimits struct {
	Memory      *Size     `yaml:"memory"`
	CPUs        *float64  `yaml:"cpus"`
	Timeout     *Duration `yaml:"timeout"`
	MaxSource   *Size     `yaml:"max_source"`
	SourceHosts []string  `yaml:"source_hosts"`
	HostNetwork bool      `yaml:"host_network"`
	KeepImages  *int      `yaml:"keep_images"`
}

// BuildsPlatform sizes the build queue of the server.
type BuildsPlatform struct {
	Parallel *int `yaml:"parallel"`
	Queue    *int `yaml:"queue"`
}

// ImageScan turns on the search for known vulnerabilities in the images that run on the server. It only reports.
type ImageScan struct {
	// Every is how often each image is scanned again (default 24h, at least 1h): new vulnerabilities are published every day.
	Every *Duration `yaml:"every"`
}

// ImageUpdates turns on the search for updates of the images that run on the server. It only reports.
type ImageUpdates struct {
	// Every is how often each registry is asked again (default 24h, at least 1h).
	Every *Duration `yaml:"every"`
}

// Retention bounds what the server keeps. Nothing is kept forever.
type Retention struct {
	Deployments *int      `yaml:"deployments"`
	Logs        *Duration `yaml:"logs"`
	Artifacts   *Duration `yaml:"artifacts"`
	Stats       *Duration `yaml:"stats"`
	// BuildCache is how much build cache the engine keeps; absent: all of it, the agent prunes nothing.
	BuildCache *Size `yaml:"build_cache"`
}

// ConnectionDef is the non-secret half of a connection: its type and its fields. The fields a type declares secret never
// appear in a file. The keys depend on the type, so the definition reads itself (connection.go).
type ConnectionDef struct {
	Type   string
	Fields map[string]string
	// Keys, for a connection of a free type (variables, token), are the names of the secret values; Values are the
	// non-secret ones.
	Keys   []string
	Values map[string]string
	Line   int
}

// ServerNotifications chooses where events go and when.
type ServerNotifications struct {
	Name       string      `yaml:"name"`
	Events     []string    `yaml:"events"`
	Channels   []string    `yaml:"channels"`
	Thresholds *Thresholds `yaml:"thresholds"`
	Cooldown   *Duration   `yaml:"cooldown"`
	// DashboardURL is where the dashboard answers ("https://keelson.example.com"): each message then links to the page of
	// what it is about. Without it a message links nowhere.
	DashboardURL string `yaml:"dashboard_url"`
}

// Thresholds are the percentages and delays that raise a host or a traffic alert.
type Thresholds struct {
	DiskPercent   *int `yaml:"disk_percent"`
	MemoryPercent *int `yaml:"memory_percent"`
	CertWarnDays  *int `yaml:"cert_warn_days"`
	// TrafficErrorPercent is the share of a host's requests answered with a 5xx, over 5 minutes, from which traffic.errors
	// is raised (default 5). It needs the access log of platform.proxy.
	TrafficErrorPercent *int `yaml:"traffic_error_percent"`
	// TrafficMinRequests is how many requests a host must have served over those 5 minutes for its share of errors to
	// count (default 20): a handful of failures on a quiet site says little.
	TrafficMinRequests *int `yaml:"traffic_min_requests"`
}

// ObservedRef is a container the agent shows but does not manage.
type ObservedRef struct {
	Container string `yaml:"container"`
}

// ---- project ------------------------------------------------------------------------------------------------------

// Project is what you own: its services, routes, secrets and environments, in one file copied as is to every server that
// hosts a part of it.
type Project struct {
	Schema  int    `yaml:"schema"`
	Doc     string `yaml:"kind"`
	Name    string `yaml:"project"`
	Meta    `yaml:",inline"`
	Enabled *bool `yaml:"enabled"`
	// Network says whether the containers of the project have a network of their own (NetworkPrivate) or share the engine's
	// with everything else on the server (NetworkShared, and what an absent key means).
	Network string `yaml:"network"`

	Source       *Source                 `yaml:"source"`
	Environments map[string]*Environment `yaml:"environments"`
	Services     map[string]*Service     `yaml:"services"`
	Resources    *Resources              `yaml:"resources"`
	// Secrets are the names of the secrets the project uses. Values are write-only, set by scope through the API.
	Secrets       []string              `yaml:"secrets"`
	Uses          []Use                 `yaml:"uses"`
	Routes        []Route               `yaml:"routes"`
	Notifications *ProjectNotifications `yaml:"notifications"`

	Owner *yaml.Node `yaml:"owner" reserved:"project.owner"`

	// Line is where the document starts in its file.
	Line int `yaml:"-"`

	node *yaml.Node
}

// IsEnabled is false only for a project the file stops.
func (p *Project) IsEnabled() bool { return p.Enabled == nil || *p.Enabled }

// The values of Project.Network.
const (
	NetworkPrivate = "private"
	NetworkShared  = "shared"
)

// ProjectNetwork is the name of the Docker network of a project whose network is private.
func ProjectNetwork(project string) string { return "keelson-net-" + project }

// PrivateNetwork is the project's own network, "" when its containers are on the engine's shared one.
func (p *Project) PrivateNetwork() string {
	if p == nil || p.Network != NetworkPrivate {
		return ""
	}
	return ProjectNetwork(p.Name)
}

// Source says where the code comes from.
type Source struct {
	Provider string `yaml:"provider"`
	// Repo is "owner/name" on the provider.
	Repo   string `yaml:"repo"`
	Branch string `yaml:"branch"`
	// Dir is a checkout kept on the server (absolute path).
	Dir   string   `yaml:"dir"`
	Hosts []string `yaml:"hosts"`
}

// Resources are the non-code things services use.
type Resources struct {
	Volumes map[string]*Volume `yaml:"volumes"`
}

// Volume is a named volume of the project.
type Volume struct {
	Meta `yaml:",inline"`
}

// ProjectNotifications overrides the channels and events of the server for this project.
type ProjectNotifications struct {
	Channels []string `yaml:"channels"`
	Events   []string `yaml:"events"`
}

// Environment is a copy of the project: production, staging, one preview per pull request. It may patch services, replace
// the routes and live on another server.
type Environment struct {
	Server  string `yaml:"server"`
	Enabled *bool  `yaml:"enabled"`
	// From copies another environment before this one's patches apply. With Per it is the template of a generated one.
	From string `yaml:"from"`
	// Per generates an environment per event: "pull_request".
	Per string    `yaml:"per"`
	TTL *Duration `yaml:"ttl"`
	Max *int      `yaml:"max"`

	On *Triggers `yaml:"on"`
	// Gate "manual" makes every deployment to the environment wait for an approval.
	Gate string `yaml:"gate"`
	// Approvals is how many people must approve, each once, before a gated deployment starts. Default 1.
	Approvals *int `yaml:"approvals"`
	// SelfApproval false refuses the approval of whoever asked for the deployment. Default true.
	SelfApproval *bool `yaml:"self_approval"`
	// Routes REPLACE the project's routes in this environment.
	Routes []Route `yaml:"routes"`
	// Services holds patches, merged deeply over the project's services. A patch is not a service: it only needs the
	// keys it changes. The merged result is checked like any service.
	Services map[string]any `yaml:"services"`
	Uses     []Use          `yaml:"uses"`
	Secrets  []string       `yaml:"secrets"`

	// patches are the raw nodes of Services, kept by the loader: a patch is merged over a service as YAML and the result
	// is read like a service.
	patches map[string]*yaml.Node
}

// Environment names and generators.
const (
	EnvProduction  = "production"
	PerPullRequest = "pull_request"
)

// Use gives a service something outside its own definition: a connection, a database of the project.
type Use struct {
	// Connection is a "<type>/<name>" connection: telegram/ops, s3/backups, or variables/stripe for a group of variables.
	Connection string `yaml:"connection"`
	// Database is a service of kind database in the same project.
	Database string `yaml:"database"`
	// Service is a container of the same project: its address in the environment.
	Service string `yaml:"service"`
	Env     UseEnv `yaml:"env"`
	// Scheme is that of the URL of a database, for a client that reads its driver there: "mysql+pymysql" for SQLAlchemy.
	Scheme string `yaml:"scheme"`
	Line   int    `yaml:"-"`
}

// UseEnv is the `env:` of a use: a map from a field of the connection to a variable name, the same for the parts
// of the address of a service or a database (AddressFields, DatabaseFields), or, for a database or a service, the name of the variable that receives the URL.
type UseEnv struct {
	// Single is the variable of the URL of a database or a service.
	Single string
	// Map is field -> variable.
	Map map[string]string
}

// IsZero says nothing was written.
func (e UseEnv) IsZero() bool { return e.Single == "" && len(e.Map) == 0 }

// ---- triggers, steps, routes ---------------------------------------------------------------------------------------

// Triggers say what starts a deployment of a service. A service without any is deployed on demand only.
type Triggers struct {
	Push        *PushTrigger `yaml:"push"`
	Tag         string       `yaml:"tag"`
	PullRequest bool         `yaml:"pull_request"`
	// Workflow is the CI workflow whose success deploys (existing behaviour: deploy_on).
	Workflow string `yaml:"workflow"`
	// Watch publishes a static or files service again when the files it takes change in the project's source.dir.
	Watch bool `yaml:"watch"`
	// ImageUpdate has the agent deploy by itself the newer image a container's registry has. Off without it.
	ImageUpdate *ImageUpdateTrigger `yaml:"image_update"`

	Schedule *yaml.Node `yaml:"schedule" reserved:"trigger:schedule"`
	Webhook  *yaml.Node `yaml:"webhook" reserved:"trigger:webhook"`
	Poll     *yaml.Node `yaml:"poll" reserved:"trigger:poll"`
}

// ImageUpdateTrigger takes the updates of the image of a container pulled from a registry.
type ImageUpdateTrigger struct {
	// Policy says how far it may go by itself: digest (the same tag built again), patch or minor (a later tag of the same
	// minor or major version, and rebuilds). Never a later major version.
	Policy string `yaml:"policy"`
	// Window is when an update may start. Without it, any time.
	Window *UpdateWindow `yaml:"window"`
	// MinAge only takes an update the agent first saw at least this long ago.
	MinAge *Duration `yaml:"min_age"`
}

// The policies of an image update.
const (
	UpdateDigest = "digest"
	UpdatePatch  = "patch"
	UpdateMinor  = "minor"
)

// UpdateWindow is a span of the wall clock, on some days of the week.
type UpdateWindow struct {
	// Days are mon, tue, wed, thu, fri, sat, sun. Default: every day.
	Days []string `yaml:"days"`
	// From and To are times of day, HH:MM. To before From crosses midnight. Both left out: the whole day.
	From string `yaml:"from"`
	To   string `yaml:"to"`
	// Timezone is an IANA name. Default: UTC.
	Timezone string `yaml:"timezone"`
}

// PushTrigger filters pushes.
type PushTrigger struct {
	Branches []string `yaml:"branches"`
	// Paths are globs of changed files: `*` within a directory, `**` across directories.
	Paths []string `yaml:"paths"`
}

// Action is what a step or a job does: exactly one of Run, Host, HTTP, Backup.
type Action struct {
	Run *RunStep `yaml:"run"`
	// Host is a command on the server. It needs platform.allow: [host_steps].
	Host []string    `yaml:"host"`
	HTTP *HTTPAction `yaml:"http"`
	// Backup names a database service of the project.
	Backup string `yaml:"backup"`
}

// RunStep is a command in a throwaway container. The workspace is mounted at /workspace.
type RunStep struct {
	// Image is a repository with a tag, or {build: Dockerfile}.
	Image ImageRef `yaml:"image"`
	// Use reuses the image an earlier step built.
	Use     string            `yaml:"use"`
	Command []string          `yaml:"command"`
	Dir     string            `yaml:"dir"`
	Env     map[string]string `yaml:"env"`
}

// ImageRef is an image name, or the Dockerfile to build one from.
type ImageRef struct {
	Name  string
	Build string
}

// IsZero says nothing was written.
func (i ImageRef) IsZero() bool { return i.Name == "" && i.Build == "" }

// HTTPAction is an HTTP call.
type HTTPAction struct {
	URL     string            `yaml:"url"`
	Method  string            `yaml:"method"`
	Headers map[string]string `yaml:"headers"`
	Body    string            `yaml:"body"`
	// Bearer is the token sent as Authorization: a secret of the project, or a variable of a service of the project.
	Bearer       *Bearer `yaml:"bearer"`
	ExpectStatus []int   `yaml:"expect_status"`
}

// Bearer names where an Authorization token comes from.
type Bearer struct {
	Secret string `yaml:"secret"`
	From   string `yaml:"from"`
	Env    string `yaml:"env"`
}

// Step is one step of a recipe: a name, one action, and its limits.
type Step struct {
	Name   string `yaml:"name"`
	Action `yaml:",inline"`

	Timeout           *Duration `yaml:"timeout"`
	Memory            *Size     `yaml:"memory"`
	CPUs              *float64  `yaml:"cpus"`
	ContinueOnFailure bool      `yaml:"continue_on_failure"`
	// OnRollback replays the step when the deployment is rolled back.
	OnRollback bool `yaml:"on_rollback"`
	// Rehearse tries the step on a copy of the databases the service uses before it runs for real. False says that it must
	// not be, and ends the advice of the review.
	Rehearse *bool `yaml:"rehearse"`
	// Secrets are the only secrets this step receives.
	Secrets []string `yaml:"secrets"`
	Retry   *Retry   `yaml:"retry"`

	RunsOn   *yaml.Node `yaml:"runs_on" reserved:"step.runs_on"`
	If       *yaml.Node `yaml:"if" reserved:"step.if"`
	Needs    *yaml.Node `yaml:"needs" reserved:"step.needs"`
	Parallel *yaml.Node `yaml:"parallel" reserved:"step.parallel"`

	Line int `yaml:"-"`
}

// Rehearses says the step is tried on a copy of the databases first.
func (s Step) Rehearses() bool { return s.Rehearse != nil && *s.Rehearse }

// Retry repeats a step that failed.
type Retry struct {
	Attempts int       `yaml:"attempts"`
	Backoff  *Duration `yaml:"backoff"`
}

// Route sends a host to a service, a redirect or an address.
type Route struct {
	Host  string   `yaml:"host"`
	Hosts []string `yaml:"hosts"`
	// To is a service, or an ordered list of static and files services: the first that has the file answers.
	To StringList `yaml:"to"`
	// Paths are rules by prefix, first match wins.
	Paths    []PathRule        `yaml:"paths"`
	Headers  map[string]string `yaml:"headers"`
	TLS      *RouteTLS         `yaml:"tls"`
	Redirect *Redirect         `yaml:"redirect"`
	// Upstream proxies to an address that is not a Keelson service.
	Upstream string       `yaml:"upstream"`
	Access   *RouteAccess `yaml:"access"`

	// Proxy tunes how the proxy talks to the service or the upstream of the route.
	Proxy *RouteProxy `yaml:"proxy"`

	DNS *yaml.Node `yaml:"dns" reserved:"route.dns"`
	TCP *yaml.Node `yaml:"tcp" reserved:"route.tcp"`

	Line int `yaml:"-"`
}

// AllHosts lists the hosts of the route.
func (r Route) AllHosts() []string {
	if r.Host != "" {
		return append([]string{r.Host}, r.Hosts...)
	}
	return r.Hosts
}

// PathRule sends one path prefix to a service.
type PathRule struct {
	Path string     `yaml:"path"`
	To   StringList `yaml:"to"`
}

// RouteTLS selects a certificate.
type RouteTLS struct {
	Certificate string `yaml:"certificate"`
}

// Redirect answers with a redirect.
type Redirect struct {
	To   string `yaml:"to"`
	Code int    `yaml:"code"`
}

// RouteAccess restricts who may reach a route. With both `allow` and `basic_auth`, a visitor must pass both.
type RouteAccess struct {
	// Allow lists the IP addresses and CIDR ranges that may reach the route.
	Allow []string `yaml:"allow"`
	// BasicAuth asks for a user name and a password.
	BasicAuth *BasicAuth `yaml:"basic_auth"`

	OIDC *yaml.Node `yaml:"oidc" reserved:"access.oidc"`
}

// BasicAuth protects a route with HTTP basic authentication.
type BasicAuth struct {
	// Realm is the name the browser shows when it asks.
	Realm string `yaml:"realm"`
	// Users maps each user name to the name of the project secret that holds its password. A secret without a value
	// closes the route.
	Users map[string]string `yaml:"users"`
	// Except are path prefixes left open: each matches the path itself and everything below it.
	Except []string `yaml:"except"`
	// Forward hands the visitor's Authorization header on to what answers the route. It is removed otherwise.
	Forward bool `yaml:"forward"`
}

// RouteProxy tunes the reverse proxy of a route. A key left out keeps the proxy's own default.
type RouteProxy struct {
	// DialTimeout is how long to wait for a connection (3s by default).
	DialTimeout *Duration `yaml:"dial_timeout"`
	// ReadTimeout is the longest wait for the next bytes of an answer.
	ReadTimeout *Duration `yaml:"read_timeout"`
	// WriteTimeout is the longest wait to send the next bytes of a request.
	WriteTimeout *Duration `yaml:"write_timeout"`
	// FlushInterval is how often a buffered answer is sent on to the visitor: a duration, or "immediate".
	FlushInterval string `yaml:"flush_interval"`
	// MaxBody is the largest request body accepted; a bigger one is answered 413.
	MaxBody *Size `yaml:"max_body"`
}

// FlushImmediate is the flush_interval that sends every piece of an answer as it arrives.
const FlushImmediate = "immediate"

// StringList is a string or a list of strings.
type StringList []string
