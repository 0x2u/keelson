package model

import (
	"fmt"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// Service is one thing of a project, with a kind. The kind decides which keys exist, so a service reads itself: it looks
// at `kind`, then decodes into the type of that kind. Spec is *Container, *Static, *Files, *Job or *Database.
type Service struct {
	Name string
	Kind string
	Spec Spec
	// Line is where the service starts in the file.
	Line int

	node *yaml.Node
}

// Spec is the typed content of a service.
type Spec interface {
	common() *Common
}

// Common holds the keys every kind of service has.
type Common struct {
	Kind    string `yaml:"kind"`
	Meta    `yaml:",inline"`
	Enabled *bool `yaml:"enabled"`
	// Server places the service on a server other than the one of its environment. Only meaningful in an environment's
	// patch.
	Server  string            `yaml:"server"`
	On      *Triggers         `yaml:"on"`
	Uses    []Use             `yaml:"uses"`
	Secrets []string          `yaml:"secrets"`
	Env     map[string]string `yaml:"env"`
	EnvFile string            `yaml:"env_file"`
	// Accepts hints which connection types the dashboard offers first.
	Accepts []string `yaml:"accepts"`
	// Gate "manual" makes a deployment wait for an approval.
	Gate string `yaml:"gate"`
	// Approvals is how many people must approve, each once, before a gated deployment starts. Default 1.
	Approvals *int `yaml:"approvals"`
	// SelfApproval false refuses the approval of whoever asked for the deployment. Default true.
	SelfApproval *bool `yaml:"self_approval"`

	Concurrency *Concurrency `yaml:"concurrency"`

	Needs   *yaml.Node `yaml:"needs" reserved:"service.needs"`
	Extends *yaml.Node `yaml:"extends" reserved:"service.extends"`
}

func (c *Common) common() *Common { return c }

// IsEnabled is false only for a service the file stops.
func (c *Common) IsEnabled() bool { return c.Enabled == nil || *c.Enabled }

// Concurrency says what happens when a deployment of the same service and environment is asked while one runs.
type Concurrency struct {
	// CancelPending replaces a waiting deployment by the newer one. Default true.
	CancelPending *bool `yaml:"cancel_pending"`
}

// Recipe is what services that build or publish something share: steps around the build, the publication, and the keys
// reserved for the richer pipeline.
type Recipe struct {
	BeforeBuild    []Step          `yaml:"before_build"`
	BeforeActivate []Step          `yaml:"before_activate"`
	AfterActivate  []Step          `yaml:"after_activate"`
	Publish        []PublishTarget `yaml:"publish"`

	Matrix    *yaml.Node `yaml:"matrix" reserved:"pipeline.matrix"`
	Cache     *yaml.Node `yaml:"cache" reserved:"pipeline.cache"`
	Artifacts *yaml.Node `yaml:"artifacts" reserved:"pipeline.artifacts"`
	Tests     *yaml.Node `yaml:"tests" reserved:"pipeline.tests"`
	Report    *yaml.Node `yaml:"report" reserved:"pipeline.report"`
	Window    *yaml.Node `yaml:"window" reserved:"pipeline.window"`
}

// PublishTarget is one place a result goes. The identity (token, key, account) is the connection's.
type PublishTarget struct {
	Target     string   `yaml:"target"`
	Connection string   `yaml:"connection"`
	From       []string `yaml:"from"`
	To         string   `yaml:"to"`
	Prefix     string   `yaml:"prefix"`
	Access     string   `yaml:"access"`
	Line       int      `yaml:"-"`
}

// Container is a Docker container kept running.
type Container struct {
	Common `yaml:",inline"`
	Recipe `yaml:",inline"`
	// Image is the repository without tag or digest. A deployment chooses the tag or the digest, never the repository.
	Image string `yaml:"image"`
	Build *Build `yaml:"build"`
	Run   *Run   `yaml:"run"`
	// Replicas is how many copies of the container run side by side on the server, the visitors shared between them
	// (run.balance). Default 1.
	Replicas *int `yaml:"replicas"`
	// Self marks the dashboard itself: it replaces itself only once the new version is healthy.
	Self   bool        `yaml:"self"`
	Docker *DockerOpts `yaml:"docker"`
}

// Run is how a container runs and how a new version replaces the old one.
type Run struct {
	// Strategy is switch (blue/green behind the proxy) or replace. Default: switch when a route targets the service.
	Strategy string `yaml:"strategy"`
	// Order is for replace: start_first (default) or stop_first, which never runs two instances.
	Order       string    `yaml:"order"`
	Port        PortSpec  `yaml:"port"`
	Publish     []string  `yaml:"publish"`
	Volumes     []string  `yaml:"volumes"`
	Network     string    `yaml:"network"`
	Restart     string    `yaml:"restart"`
	Command     []string  `yaml:"command"`
	Entrypoint  []string  `yaml:"entrypoint"`
	Health      *Health   `yaml:"health"`
	StopTimeout *Duration `yaml:"stop_timeout"`
	Drain       *Duration `yaml:"drain"`
	Soak        *Duration `yaml:"soak"`
	Canary      *Canary   `yaml:"canary"`
	// Balance is how the visitors are shared between the replicas: least_conn (default), round_robin or sticky.
	Balance  string    `yaml:"balance"`
	Verify   []Verify  `yaml:"verify"`
	Analysis *Analysis `yaml:"analysis"`
	// Vulnerabilities refuses an image with known vulnerabilities, before anything of a deployment starts.
	Vulnerabilities *Vulnerabilities    `yaml:"vulnerabilities"`
	Log             *LogOpts            `yaml:"log"`
	KeepImages      *int                `yaml:"keep_images"`
	Resources       *ContainerResources `yaml:"resources"`
}

// Health is exactly one probe, or the short form `path:` for an HTTP one.
type Health struct {
	Path      string     `yaml:"path"`
	HTTP      *HTTPProbe `yaml:"http"`
	TCP       *TCPProbe  `yaml:"tcp"`
	Exec      []string   `yaml:"exec"`
	Docker    bool       `yaml:"docker"`
	None      bool       `yaml:"none"`
	Heartbeat *yaml.Node `yaml:"heartbeat" reserved:"probe:heartbeat"`

	Timeout     *Duration `yaml:"timeout"`
	StableAfter *Duration `yaml:"stable_after"`
	Interval    *Duration `yaml:"interval"`
	Retries     *int      `yaml:"retries"`
}

// HTTPProbe is an HTTP request on the container.
type HTTPProbe struct {
	Path   string `yaml:"path"`
	Status int    `yaml:"status"`
	Port   int    `yaml:"port"`
}

// TCPProbe checks that a port accepts a connection.
type TCPProbe struct {
	Port int `yaml:"port"`
}

// Canary shows a new version to growing shares of visitors, each watched.
type Canary struct {
	Steps []int     `yaml:"steps"`
	Hold  *Duration `yaml:"hold"`
}

// Verify is a page requested on the new version during the soak.
type Verify struct {
	Path   string `yaml:"path"`
	Status int    `yaml:"status"`
}

// Analysis judges a new version by Prometheus queries.
type Analysis struct {
	Address      string    `yaml:"address"`
	Metrics      []Metric  `yaml:"metrics"`
	Interval     *Duration `yaml:"interval"`
	FailureLimit *int      `yaml:"failure_limit"`
	NoData       string    `yaml:"no_data"`
}

// Metric is one bounded query.
type Metric struct {
	Name  string   `yaml:"name"`
	Query string   `yaml:"query"`
	Max   *float64 `yaml:"max"`
	Min   *float64 `yaml:"min"`
}

// Vulnerabilities says what the known vulnerabilities of the image mean for the service.
type Vulnerabilities struct {
	// Block refuses to deploy an image with a vulnerability of this severity or worse that a newer package fixes:
	// critical or high. Absent: nothing is refused.
	Block string `yaml:"block"`
	// Ignore are the vulnerabilities that were looked at and accepted.
	Ignore []AcceptedVulnerability `yaml:"ignore"`
	// OnError is what a deployment does when the image cannot be checked: fail (the default) or allow.
	OnError string `yaml:"on_error"`
}

// AcceptedVulnerability is one the service accepts, and why.
type AcceptedVulnerability struct {
	// ID is its public name, such as CVE-2026-1234.
	ID     string `yaml:"id"`
	Reason string `yaml:"reason"`
	// Until is the last day (UTC) it is accepted, such as 2027-03-01. Absent: until the entry is removed.
	Until string `yaml:"until"`
}

// The values of Vulnerabilities.Block and OnError.
const (
	BlockCritical = "critical"
	BlockHigh     = "high"
	OnErrorFail   = "fail"
	OnErrorAllow  = "allow"
)

// Acceptance is the entry that names the vulnerability id, whether it still holds or not (see Holds); nil when none does.
func (v *Vulnerabilities) Acceptance(id string) *AcceptedVulnerability {
	if v == nil {
		return nil
	}
	for i := range v.Ignore {
		if strings.EqualFold(v.Ignore[i].ID, id) {
			return &v.Ignore[i]
		}
	}
	return nil
}

// Holds says the vulnerability is still accepted at now.
func (a *AcceptedVulnerability) Holds(now time.Time) bool {
	if a.Until == "" {
		return true
	}
	last, err := time.Parse(time.DateOnly, a.Until)
	return err == nil && now.Before(last.AddDate(0, 0, 1))
}

// LogOpts sets how Docker keeps the container's output.
type LogOpts struct {
	Driver  string `yaml:"driver"`
	MaxSize *Size  `yaml:"max_size"`
	MaxFile *int   `yaml:"max_file"`
}

// ContainerResources caps a container.
type ContainerResources struct {
	Memory *Size      `yaml:"memory"`
	CPUs   *float64   `yaml:"cpus"`
	GPU    *yaml.Node `yaml:"gpu" reserved:"resources.gpu"`
}

// DockerOpts passes options through that the model does not express. The list is closed; the dangerous ones need the
// server's permission (platform.allow).
type DockerOpts struct {
	User       string            `yaml:"user"`
	CapAdd     []string          `yaml:"cap_add"`
	CapDrop    []string          `yaml:"cap_drop"`
	Devices    []string          `yaml:"devices"`
	ExtraHosts []string          `yaml:"extra_hosts"`
	DNS        []string          `yaml:"dns"`
	Sysctls    map[string]string `yaml:"sysctls"`
	Init       bool              `yaml:"init"`
	ShmSize    *Size             `yaml:"shm_size"`
	Ulimits    map[string]string `yaml:"ulimits"`
	Tmpfs      []string          `yaml:"tmpfs"`
	ReadOnly   bool              `yaml:"read_only"`
	Labels     map[string]string `yaml:"labels"`

	Privileged bool   `yaml:"privileged"`
	PID        string `yaml:"pid"`
	IPC        string `yaml:"ipc"`
}

// Build lets the agent build the image from the project's source.
type Build struct {
	// Preset writes the Dockerfile: nextjs, node, vite, static, python, go or php. Alternative to Dockerfile.
	Preset     string `yaml:"preset"`
	Dockerfile string `yaml:"dockerfile"`
	// Preset tuning.
	Install      string `yaml:"install"`
	BuildCommand string `yaml:"build_command"`
	Start        string `yaml:"start"`
	OutputDir    string `yaml:"output_dir"`
	Node         string `yaml:"node"`
	Python       string `yaml:"python"`
	PHP          string `yaml:"php"`
	SPA          *bool  `yaml:"spa"`
	Standalone   bool   `yaml:"standalone"`
	// Keep are the files and folders the program writes and that outlive its container, by their path in Context: the image
	// links them into the volume mounted at KeptDir. A folder ends with a slash.
	Keep []string `yaml:"keep"`

	Context     string            `yaml:"context"`
	Target      string            `yaml:"target"`
	Args        map[string]string `yaml:"args"`
	Timeout     *Duration         `yaml:"timeout"`
	Memory      *Size             `yaml:"memory"`
	CPUs        *float64          `yaml:"cpus"`
	MaxSource   *Size             `yaml:"max_source"`
	Network     string            `yaml:"network"`
	Database    bool              `yaml:"database"`
	Platform    string            `yaml:"platform"`
	SourceHosts []string          `yaml:"source_hosts"`
	// On is the server that builds, when it is not the one that runs the service. An input, not a placement: the file is
	// kept on both servers, and the server that runs the service does not build its commits itself. The builder builds the
	// commit (with its own build variables, within its platform.build_limits), the image is handed to the server that runs
	// the service, and a version is deployed there.
	On string `yaml:"on"`
}

// Static is a folder of files served by the proxy: a version directory behind a `current` link.
type Static struct {
	Common `yaml:",inline"`
	Recipe `yaml:",inline"`
	// From are globs relative to the build workspace.
	From  []string `yaml:"from"`
	Keep  *int     `yaml:"keep"`
	Serve *Serve   `yaml:"serve"`
}

// Serve says how the files are served.
type Serve struct {
	Index    string   `yaml:"index"`
	NotFound string   `yaml:"not_found"`
	TryFiles []string `yaml:"try_files"`
	// Immutable are path globs that get a far-future Cache-Control.
	Immutable []string `yaml:"immutable"`
}

// Files is a set of versioned files built by steps and published.
type Files struct {
	Common `yaml:",inline"`
	Recipe `yaml:",inline"`
	Steps  []Step `yaml:"steps"`
	Keep   *int   `yaml:"keep"`
}

// Job runs on a schedule or on demand.
type Job struct {
	Common `yaml:",inline"`
	// Schedule is a cron expression, a descriptor (@daily) or "@every 10m". Absent: manual only.
	Schedule     string    `yaml:"schedule"`
	Timezone     string    `yaml:"timezone"`
	Timeout      *Duration `yaml:"timeout"`
	AlertAfter   *int      `yaml:"alert_after"`
	RealertAfter *Duration `yaml:"realert_after"`
	CatchUp      bool      `yaml:"catch_up"`
	Paused       bool      `yaml:"paused"`
	// Build makes the image the job runs in from the project's source: a deployment builds it, and every run uses the
	// version in force. `run` is then optional: without it the image runs its own command.
	Build  *Build `yaml:"build"`
	Action `yaml:",inline"`
	Retry  *Retry `yaml:"retry"`
}

// Does is the action of the job. One that is built runs its image, whether or not it says more in `run`.
func (j *Job) Does() Action {
	a := j.Action
	if j.Build != nil && a.Run == nil {
		a.Run = &RunStep{}
	}
	return a
}

// Database is a data store with backups.
type Database struct {
	Common `yaml:",inline"`
	Engine string `yaml:"engine"`
	// Managed puts the database on the platform's PostgreSQL; otherwise Host and the rest name an existing server.
	Managed  bool   `yaml:"managed"`
	Shared   bool   `yaml:"shared"`
	Host     string `yaml:"host"`
	Port     int    `yaml:"port"`
	Database string `yaml:"database"`
	User     string `yaml:"user"`
	Version  int    `yaml:"version"`
	Network  string `yaml:"network"`
	SSLMode  string `yaml:"ssl_mode"`
	// Volume is the named volume of a file-based engine: what a `volume` database is, or the one a sqlite file is in.
	Volume  string   `yaml:"volume"`
	Path    string   `yaml:"path"`
	Backups *Backups `yaml:"backups"`
}

// Backups schedule and keep copies of a database.
type Backups struct {
	Schedule      string        `yaml:"schedule"`
	Timezone      string        `yaml:"timezone"`
	Timeout       *Duration     `yaml:"timeout"`
	AlertAfter    *int          `yaml:"alert_after"`
	RealertAfter  *Duration     `yaml:"realert_after"`
	CatchUp       bool          `yaml:"catch_up"`
	Paused        bool          `yaml:"paused"`
	Keep          *int          `yaml:"keep"`
	KeepDays      int           `yaml:"keep_days"`
	KeepPreDeploy *int          `yaml:"keep_pre_deploy"`
	Recipients    []string      `yaml:"recipients"`
	Destinations  []Destination `yaml:"destinations"`
}

// Destination is where a backup goes: a local directory, or an s3 connection.
type Destination struct {
	Local      string `yaml:"local"`
	Connection string `yaml:"connection"`
	Line       int    `yaml:"-"`
}

func (c *Container) common() *Common { return &c.Common }
func (s *Static) common() *Common    { return &s.Common }
func (f *Files) common() *Common     { return &f.Common }
func (j *Job) common() *Common       { return &j.Common }
func (d *Database) common() *Common  { return &d.Common }

// newSpec returns an empty spec of a kind, nil when the kind has none.
func newSpec(kind string) Spec {
	switch kind {
	case "container":
		return &Container{}
	case "static":
		return &Static{}
	case "files":
		return &Files{}
	case "job":
		return &Job{}
	case "database":
		return &Database{}
	}
	return nil
}

// UnmarshalYAML reads the kind first, then the keys of that kind. Unknown keys are not this method's concern: the
// loader's walk reports them with their line before anything is decoded.
func (s *Service) UnmarshalYAML(n *yaml.Node) error {
	n = deref(n)
	s.Line = n.Line
	s.node = n
	if n.Kind != yaml.MappingNode {
		return typeError(n, "a service must be a mapping with a kind")
	}
	s.Kind = text(n, "kind")
	spec := newSpec(s.Kind)
	if spec == nil {
		// The loader reports the kind (unknown or reserved) from the walk; there is nothing to decode into.
		return nil
	}
	if err := n.Decode(spec); err != nil {
		return err
	}
	s.Spec = spec
	return nil
}

// Common returns the shared keys, nil for a service of a kind that did not decode.
func (s *Service) Common() *Common {
	if s == nil || s.Spec == nil {
		return nil
	}
	return s.Spec.common()
}

func (s *Service) String() string { return fmt.Sprintf("%s service %q", s.Kind, s.Name) }

// OnHostNetwork reports whether the containers of the service run on the network of the host.
func (s *Service) OnHostNetwork() bool {
	c, ok := s.Spec.(*Container)
	return ok && c.Run != nil && c.Run.Network == "host"
}
