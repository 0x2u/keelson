package model

import (
	"fmt"
	"slices"
	"time"
)

// What a key left out of a server file means. Every method accepts a nil server and a server without the section.

// Defaults of the platform.
const (
	// DefaultProxyAdmin is where Caddy's admin API listens.
	DefaultProxyAdmin = "http://127.0.0.1:2019"

	DefaultPostgresVersion = 16
	DefaultPostgresPort    = 5442
	DefaultPostgresMemory  = 512 << 20
	DefaultMySQLPort       = 3316
	DefaultMySQLMemory     = 512 << 20

	DefaultBuildsParallel = 1
	DefaultBuildsQueue    = 20

	// Retention: nothing is kept forever.
	DefaultRetentionDeployments = 200
	DefaultRetentionLogs        = 30 * 24 * time.Hour
	DefaultRetentionArtifacts   = 14 * 24 * time.Hour
	DefaultRetentionStats       = 24 * time.Hour

	// DefaultImageScanEvery is how often an image in use is scanned again.
	DefaultImageScanEvery = 24 * time.Hour
	// DefaultImageUpdatesEvery is how often an update of an image in use is looked for.
	DefaultImageUpdatesEvery = 24 * time.Hour

	DefaultDiskPercent = 85
	// DefaultMemoryPercent is a share in use, like the disk's: 90 raises memory.low when 10% of the memory is left.
	DefaultMemoryPercent = 90
	DefaultCertWarnDays  = 14
	DefaultCooldown      = 5 * time.Minute
	// DefaultTrafficErrorPercent and DefaultTrafficMinRequests raise traffic.errors when 5% of a host's requests over 5
	// minutes, and at least 20 of them, were answered with a 5xx.
	DefaultTrafficErrorPercent = 5
	DefaultTrafficMinRequests  = 20
)

func (s *Server) platform() *Platform {
	if s == nil || s.Platform == nil {
		return &Platform{}
	}
	return s.Platform
}

// Allows says the server grants a privilege (Platform.Allow) to the files of projects.
func (s *Server) Allows(privilege string) bool { return slices.Contains(s.platform().Allow, privilege) }

// ProxyAdmin is the address of Caddy's admin API.
func (s *Server) ProxyAdmin() string {
	if px := s.platform().Proxy; px != nil && px.Admin != "" {
		return px.Admin
	}
	return DefaultProxyAdmin
}

// ProxyAccessLog is the file the proxy writes its access log to; empty for none.
func (s *Server) ProxyAccessLog() string {
	if px := s.platform().Proxy; px != nil {
		return px.AccessLog
	}
	return ""
}

// DatabaseServerSettings are the settings of a database server of the platform with every default filled in.
type DatabaseServerSettings struct {
	Version int
	Port    int
	Memory  Size
}

// PostgresSettings returns the settings of the platform's PostgreSQL.
func (s *Server) PostgresSettings() DatabaseServerSettings {
	out := DatabaseServerSettings{Version: DefaultPostgresVersion, Port: DefaultPostgresPort, Memory: DefaultPostgresMemory}
	if pg := s.platform().Postgres; pg != nil {
		if pg.Version != nil {
			out.Version = *pg.Version
		}
		if pg.Port != nil {
			out.Port = *pg.Port
		}
		if pg.Memory != nil {
			out.Memory = *pg.Memory
		}
	}
	return out
}

// MySQLSettings returns the settings of the platform's MySQL. Its version is not one of them: there is one.
func (s *Server) MySQLSettings() DatabaseServerSettings {
	out := DatabaseServerSettings{Version: 8, Port: DefaultMySQLPort, Memory: DefaultMySQLMemory}
	if my := s.platform().MySQL; my != nil {
		if my.Port != nil {
			out.Port = *my.Port
		}
		if my.Memory != nil {
			out.Memory = *my.Memory
		}
	}
	return out
}

// BuildQueue is how many builds run at once on the server, and how many may wait before one is refused.
func (s *Server) BuildQueue() (parallel, queue int) {
	parallel, queue = DefaultBuildsParallel, DefaultBuildsQueue
	if b := s.platform().Builds; b != nil {
		if b.Parallel != nil {
			parallel = *b.Parallel
		}
		if b.Queue != nil {
			queue = *b.Queue
		}
	}
	return parallel, queue
}

// BuildCeilings are the limits of the builds this server accepts for other servers, every default filled in. A request
// above a ceiling is refused, never clamped.
type BuildCeilings struct {
	// Memory is the ceiling in bytes; 0 is none.
	Memory      int64
	CPUs        float64
	Timeout     time.Duration
	MaxSource   int64
	SourceHosts []string
	HostNetwork bool
	KeepImages  int
}

// BuildCeilings returns the limits of the builds of this server.
func (s *Server) BuildCeilings() BuildCeilings {
	out := BuildCeilings{CPUs: MaxBuildCPUs, Timeout: MaxBuildTimeout, MaxSource: MaxBuildMaxSource, SourceHosts: DefaultSourceHosts(), KeepImages: DefaultKeepImages}
	l := s.platform().BuildLimits
	if l == nil {
		return out
	}
	if l.Memory != nil {
		out.Memory = l.Memory.Bytes()
	}
	if l.CPUs != nil {
		out.CPUs = *l.CPUs
	}
	if l.Timeout != nil {
		out.Timeout = l.Timeout.Std()
	}
	if l.MaxSource != nil {
		out.MaxSource = l.MaxSource.Bytes()
	}
	if len(l.SourceHosts) > 0 {
		out.SourceHosts = slices.Clone(l.SourceHosts)
	}
	out.HostNetwork = l.HostNetwork
	if l.KeepImages != nil {
		out.KeepImages = *l.KeepImages
	}
	return out
}

// Check refuses a build block that asks for more than the ceilings allow: a build made for another server runs the
// operator's Dockerfile with the builder's resources, and the ceilings are what the builder's operator granted. Nothing is
// clamped: a request above a ceiling is refused whole, with the first thing that is too much.
func (c BuildCeilings) Check(b *Build) error {
	if b == nil {
		return nil
	}
	if m := b.MemoryBytes(); c.Memory > 0 && m > c.Memory {
		return fmt.Errorf("the build asks for %s of memory and this server's ceiling is %s (platform.build_limits.memory)", ByteSize(m), ByteSize(c.Memory))
	}
	if n := b.CPUCount(); n > c.CPUs {
		return fmt.Errorf("the build asks for %g CPUs and this server's ceiling is %g (platform.build_limits.cpus)", n, c.CPUs)
	}
	if t := b.TimeoutFor(); t > c.Timeout {
		return fmt.Errorf("the build's timeout is %s and this server's ceiling is %s (platform.build_limits.timeout)", t, c.Timeout)
	}
	if m := b.MaxSourceBytes(); m > c.MaxSource {
		return fmt.Errorf("the build accepts a source of %s and this server's ceiling is %s (platform.build_limits.max_source)", ByteSize(m), ByteSize(c.MaxSource))
	}
	for _, h := range b.SourceHostList() {
		if !slices.Contains(c.SourceHosts, h) {
			return fmt.Errorf("the build downloads its source from %s, which is not in this server's platform.build_limits.source_hosts", h)
		}
	}
	if b.Network == BuildNetworkHost && !c.HostNetwork {
		return fmt.Errorf("the build runs on the host network, which this server does not allow (platform.build_limits.host_network)")
	}
	return nil
}

// IsNamed reports whether this server is the one called name in a file (`build.on`, a placement): false for a server
// that has no name, which can be none of them.
func (s *Server) IsNamed(name string) bool { return s != nil && s.Name != "" && s.Name == name }

// ByteSize is a number of bytes written for a person (1.5 GiB).
type ByteSize int64

func (n ByteSize) String() string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", int64(n))
	}
	div, exp := int64(unit), 0
	for v := int64(n) / unit; v >= unit; v /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %ciB", float64(n)/float64(div), "KMGTPE"[exp])
}

// RetentionPolicy is what the server keeps, every default filled in: the newest deployments of each service, and how long
// the logs, the build artifacts and the stats stay.
type RetentionPolicy struct {
	Deployments int
	Logs        time.Duration
	Artifacts   time.Duration
	Stats       time.Duration
	// BuildCache is in bytes; zero: the build cache is not pruned.
	BuildCache int64
}

// RetentionPolicy returns what the server keeps.
func (s *Server) RetentionPolicy() RetentionPolicy {
	out := RetentionPolicy{Deployments: DefaultRetentionDeployments, Logs: DefaultRetentionLogs, Artifacts: DefaultRetentionArtifacts, Stats: DefaultRetentionStats}
	r := s.platform().Retention
	if r == nil {
		return out
	}
	if r.Deployments != nil {
		out.Deployments = *r.Deployments
	}
	if r.Logs != nil {
		out.Logs = r.Logs.Std()
	}
	if r.Artifacts != nil {
		out.Artifacts = r.Artifacts.Std()
	}
	if r.Stats != nil {
		out.Stats = r.Stats.Std()
	}
	if r.BuildCache != nil {
		out.BuildCache = r.BuildCache.Bytes()
	}
	return out
}

// ImageScanEvery is how often the images in use are scanned for known vulnerabilities; false when the file does not ask for it.
func (s *Server) ImageScanEvery() (time.Duration, bool) {
	scan := s.platform().ImageScan
	switch {
	case scan == nil:
		return 0, false
	case scan.Every == nil:
		return DefaultImageScanEvery, true
	}
	return scan.Every.Std(), true
}

// BackupPlan is the keys and destinations of platform.backups, the zero value when the file has none.
func (s *Server) BackupPlan() BackupDefaults {
	if b := s.platform().Backups; b != nil {
		return *b
	}
	return BackupDefaults{}
}

// ImageUpdatesEvery is how often updates of the images in use are looked for; false when the file does not ask for it.
func (s *Server) ImageUpdatesEvery() (time.Duration, bool) {
	up := s.platform().ImageUpdates
	switch {
	case up == nil:
		return 0, false
	case up.Every == nil:
		return DefaultImageUpdatesEvery, true
	}
	return up.Every.Std(), true
}

// defaultEvents is what is sent when a server's notifications name no events: everything that needs attention, without
// the success of every routine deployment.
var defaultEvents = []string{
	"deployment.failed", "deployment.rolled_back", "deployment.rollback_failed", "deployment.pending_approval",
	"service.down", "service.degraded", "service.recovered", "job.failed", "job.recovered",
	"certificate.expiring", "certificate.renewed", "proxy.drifted", "traffic.errors", "traffic.recovered",
	"image.outdated", "image.vulnerable", "disk.filling", "server.unreachable", "server.recovered",
	"server.restarted", "server.restart_failed", "site.unreachable", "site.recovered",
}

// DefaultEvents lists the events sent when none is chosen.
func DefaultEvents() []string { return slices.Clone(defaultEvents) }

// EventList is what the server sends: its events, else DefaultEvents. An empty `events: []` sends nothing.
func (n *ServerNotifications) EventList() []string {
	if n == nil || n.Events == nil {
		return DefaultEvents()
	}
	return slices.Clone(n.Events)
}

func (n *ServerNotifications) thresholds() *Thresholds {
	if n == nil || n.Thresholds == nil {
		return &Thresholds{}
	}
	return n.Thresholds
}

// DiskAlertPercent is the share of a filesystem in use from which disk.high is raised.
func (n *ServerNotifications) DiskAlertPercent() int {
	if t := n.thresholds(); t.DiskPercent != nil {
		return *t.DiskPercent
	}
	return DefaultDiskPercent
}

// MemoryAlertPercent is the share of memory in use from which memory.low is raised.
func (n *ServerNotifications) MemoryAlertPercent() int {
	if t := n.thresholds(); t.MemoryPercent != nil {
		return *t.MemoryPercent
	}
	return DefaultMemoryPercent
}

// CertWarnDaysBefore is how many days before a certificate expires certificate.expiring is raised.
func (n *ServerNotifications) CertWarnDaysBefore() int {
	if t := n.thresholds(); t.CertWarnDays != nil {
		return *t.CertWarnDays
	}
	return DefaultCertWarnDays
}

// TrafficErrorPercent is the share of a host's requests, over 5 minutes, answered with a 5xx from which traffic.errors is
// raised.
func (n *ServerNotifications) TrafficErrorPercent() int {
	if t := n.thresholds(); t.TrafficErrorPercent != nil {
		return *t.TrafficErrorPercent
	}
	return DefaultTrafficErrorPercent
}

// TrafficMinRequests is how many requests a host must have served over 5 minutes for traffic.errors to judge it.
func (n *ServerNotifications) TrafficMinRequests() int {
	if t := n.thresholds(); t.TrafficMinRequests != nil {
		return *t.TrafficMinRequests
	}
	return DefaultTrafficMinRequests
}

// CooldownFor is the time a service that went down must wait before a new service.down is sent for it.
func (n *ServerNotifications) CooldownFor() time.Duration {
	if n == nil || n.Cooldown == nil {
		return DefaultCooldown
	}
	return n.Cooldown.Std()
}
