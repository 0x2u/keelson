package model

import (
	"reflect"
	"testing"
	"time"

	"gopkg.in/yaml.v3"
)

// These numbers are documented behaviour: a change here is a change of what every file without the key means.
func TestDocumentedDefaultValues(t *testing.T) {
	for _, c := range []struct {
		name      string
		got, want any
	}{
		{"stop timeout", DefaultStopTimeout, 10 * time.Second},
		{"health timeout", DefaultHealthTimeout, 90 * time.Second},
		{"stable after", DefaultStableAfter, 10 * time.Second},
		{"health interval", DefaultHealthInterval, time.Second},
		{"drain", DefaultDrain, 5 * time.Second},
		{"soak", DefaultSoak, 30 * time.Second},
		{"canary hold", DefaultCanaryHold, time.Minute},
		{"keep images", DefaultKeepImages, 3},
		{"keep versions", DefaultKeepVersions, 3},
		{"restart", DefaultRestart, "unless-stopped"},
		{"port env", DefaultPortEnv, "PORT"},
		{"log driver", DefaultLogDriver, "json-file"},
		{"log max size", DefaultLogMaxSize, 10 << 20},
		{"log max file", DefaultLogMaxFile, 3},
		{"prometheus", DefaultPrometheus, "http://127.0.0.1:9090"},
		{"metric interval", DefaultMetricInterval, 10 * time.Second},
		{"failure limit", DefaultFailureLimit, 3},
		{"job timeout", DefaultJobTimeout, time.Minute},
		{"alert after", DefaultAlertAfter, 1},
		{"realert after", DefaultRealertAfter, 24 * time.Hour},
		{"backup timeout", DefaultBackupTimeout, 30 * time.Minute},
		{"backup keep", DefaultBackupKeep, 14},
		{"backup keep pre deploy", DefaultBackupKeepPreDeploy, 5},
		{"database port", DefaultDatabasePort, 5432},
		{"database network", DefaultDatabaseNetwork, "host"},
		{"preview ttl", DefaultPreviewTTL, 168 * time.Hour},
		{"preview max", DefaultPreviewMax, 5},
		{"preview number", MaxPreviewNumber, 999999},
		{"preview min ttl", MinPreviewTTL, time.Minute},
		{"preview largest max", MaxPreviewMax, 100},
		{"build timeout", DefaultBuildTimeout, 15 * time.Minute},
		{"build memory", DefaultBuildMemory, 2 << 30},
		{"build cpus", DefaultBuildCPUs, 2.0},
		{"build max source", DefaultBuildMaxSource, 512 << 20},
		{"build dockerfile", DefaultBuildDockerfile, "Dockerfile"},
		{"build context", DefaultBuildContext, "."},
		{"build ceiling timeout", MaxBuildTimeout, time.Hour},
		{"build ceiling cpus", MaxBuildCPUs, 256.0},
		{"build ceiling source", MaxBuildMaxSource, 8 << 30},
		{"preset node", DefaultPresetNode, "22"},
		{"preset output", DefaultPresetOutputDir, "dist"},
		{"preset dockerfile", PresetDockerfile, ".keelson.Dockerfile"},
		{"proxy admin", DefaultProxyAdmin, "http://127.0.0.1:2019"},
		{"postgres version", DefaultPostgresVersion, 16},
		{"postgres port", DefaultPostgresPort, 5442},
		{"postgres memory", DefaultPostgresMemory, 512 << 20},
		{"builds parallel", DefaultBuildsParallel, 1},
		{"builds queue", DefaultBuildsQueue, 20},
		{"retention deployments", DefaultRetentionDeployments, 200},
		{"retention logs", DefaultRetentionLogs, 30 * 24 * time.Hour},
		{"retention artifacts", DefaultRetentionArtifacts, 14 * 24 * time.Hour},
		{"retention stats", DefaultRetentionStats, 24 * time.Hour},
		{"disk percent", DefaultDiskPercent, 85},
		{"memory percent", DefaultMemoryPercent, 90},
		{"cert warn days", DefaultCertWarnDays, 14},
		{"cooldown", DefaultCooldown, 5 * time.Minute},
	} {
		if !reflect.DeepEqual(c.got, c.want) {
			t.Errorf("%s: %v (%T), documented %v (%T)", c.name, c.got, c.got, c.want, c.want)
		}
	}
}

func TestRunDefaults(t *testing.T) {
	for _, r := range []*Run{nil, {}} {
		if got := r.Stop(); got != 10*time.Second {
			t.Errorf("stop: %v", got)
		}
		if got := r.DrainFor(StrategySwitch); got != 5*time.Second {
			t.Errorf("drain: %v", got)
		}
		if got := r.SoakFor(StrategySwitch); got != 30*time.Second {
			t.Errorf("soak: %v", got)
		}
		if got := r.ImagesToKeep(); got != 3 {
			t.Errorf("keep: %d", got)
		}
		if got := r.RestartPolicy(); got != "unless-stopped" {
			t.Errorf("restart: %s", got)
		}
		if got := r.PortEnvName(); got != "PORT" {
			t.Errorf("port env: %s", got)
		}
		if got := r.LogSettings(); got != (LogSettings{Driver: "json-file", MaxSize: 10 << 20, MaxFile: 3}) {
			t.Errorf("log: %+v", got)
		}
		if r.HealthSpec() != nil {
			t.Errorf("health")
		}
	}
}

func TestRunValuesOfTheFileWin(t *testing.T) {
	r := &Run{
		StopTimeout: D(0), Drain: D(time.Second), Soak: D(0), KeepImages: new(7), Restart: "no",
		Port: PortSpec{Env: "LISTEN"}, Log: &LogOpts{Driver: "local", MaxSize: S(1 << 20), MaxFile: new(9)},
	}
	if r.Stop() != 0 || r.DrainFor(StrategySwitch) != time.Second || r.SoakFor(StrategySwitch) != 0 {
		t.Errorf("durations: %v %v %v", r.Stop(), r.DrainFor(StrategySwitch), r.SoakFor(StrategySwitch))
	}
	if r.ImagesToKeep() != 7 || r.RestartPolicy() != "no" || r.PortEnvName() != "LISTEN" {
		t.Errorf("%d %s %s", r.ImagesToKeep(), r.RestartPolicy(), r.PortEnvName())
	}
	if got := r.LogSettings(); got != (LogSettings{Driver: "local", MaxSize: 1 << 20, MaxFile: 9}) {
		t.Errorf("log: %+v", got)
	}
	// Only a switch drains and soaks.
	if r.DrainFor(StrategyReplace) != 0 || (&Run{Soak: D(time.Minute)}).SoakFor(StrategyReplace) != 0 {
		t.Errorf("a replace has no drain and no soak")
	}
}

func TestStrategyAndOrder(t *testing.T) {
	cases := []struct {
		name     string
		run      *Run
		routed   bool
		strategy string
		order    string
	}{
		{"nothing, not routed", nil, false, StrategyReplace, OrderStartFirst},
		{"nothing, routed", &Run{}, true, StrategySwitch, OrderStartFirst},
		{"declared switch", &Run{Strategy: "switch"}, false, StrategySwitch, OrderStartFirst},
		{"declared replace on a routed service", &Run{Strategy: "replace"}, true, StrategyReplace, OrderStartFirst},
		{"stop first", &Run{Order: "stop_first"}, false, StrategyReplace, OrderStopFirst},
		{"fixed ports cannot start first", &Run{Publish: []string{"80:80"}}, false, StrategyReplace, OrderStopFirst},
		{"host ports cannot start first", &Run{Port: PortSpec{Host: []int{3000, 3001}}}, false, StrategyReplace, OrderStopFirst},
	}
	for _, c := range cases {
		if got := c.run.EffectiveStrategy(c.routed); got != c.strategy {
			t.Errorf("%s: strategy %s, want %s", c.name, got, c.strategy)
		}
		if got := c.run.EffectiveOrder(); got != c.order {
			t.Errorf("%s: order %s, want %s", c.name, got, c.order)
		}
	}
}

func TestHealthProbe(t *testing.T) {
	cases := []struct {
		name string
		h    *Health
		want Probe
	}{
		{"none written", nil, Probe{Kind: ProbeAuto}},
		{"timings only", &Health{Timeout: D(time.Minute)}, Probe{Kind: ProbeAuto}},
		{"short form", &Health{Path: "/up"}, Probe{Kind: ProbeHTTP, Path: "/up"}},
		{"http", &Health{HTTP: &HTTPProbe{Path: "/up", Status: 204, Port: 9000}}, Probe{Kind: ProbeHTTP, Path: "/up", Status: 204, Port: 9000}},
		{"tcp", &Health{TCP: &TCPProbe{Port: 6379}}, Probe{Kind: ProbeTCP, Port: 6379}},
		{"exec", &Health{Exec: []string{"./ping", "-q"}}, Probe{Kind: ProbeExec, Command: []string{"./ping", "-q"}}},
		{"docker", &Health{Docker: true}, Probe{Kind: ProbeDocker}},
		{"none", &Health{None: true}, Probe{Kind: ProbeNone}},
	}
	for _, c := range cases {
		if got := c.h.Probe(); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %+v, want %+v", c.name, got, c.want)
		}
	}
}

func TestHealthTimings(t *testing.T) {
	var none *Health
	for _, h := range []*Health{none, {}} {
		if h.Wait() != 90*time.Second || h.Stable() != 10*time.Second || h.Every() != time.Second || h.StableAfterSet() {
			t.Errorf("defaults: %v %v %v %v", h.Wait(), h.Stable(), h.Every(), h.StableAfterSet())
		}
	}
	h := &Health{Timeout: D(5 * time.Second), StableAfter: D(0), Interval: D(250 * time.Millisecond)}
	if h.Wait() != 5*time.Second || h.Stable() != 0 || h.Every() != 250*time.Millisecond || !h.StableAfterSet() {
		t.Errorf("file: %v %v %v %v", h.Wait(), h.Stable(), h.Every(), h.StableAfterSet())
	}
}

func TestCanaryAndAnalysisDefaults(t *testing.T) {
	var c *Canary
	if c.HoldFor() != time.Minute || c.Duration() != 0 {
		t.Errorf("nil canary: %v %v", c.HoldFor(), c.Duration())
	}
	c = &Canary{Steps: []int{10, 50}}
	if c.HoldFor() != time.Minute || c.Duration() != 2*time.Minute {
		t.Errorf("canary: %v %v", c.HoldFor(), c.Duration())
	}
	c.Hold = D(5 * time.Minute)
	if c.Duration() != 10*time.Minute {
		t.Errorf("canary duration: %v", c.Duration())
	}

	var a *Analysis
	if a.Every() != 10*time.Second || a.Limit() != 3 || a.OnNoData() != NoDataPass || a.PrometheusAddress() != "http://127.0.0.1:9090" {
		t.Errorf("analysis defaults: %v %d %s %s", a.Every(), a.Limit(), a.OnNoData(), a.PrometheusAddress())
	}
	a = &Analysis{Address: "http://prom:9090/", Interval: D(time.Second), FailureLimit: new(1), NoData: NoDataFail}
	if a.Every() != time.Second || a.Limit() != 1 || a.OnNoData() != NoDataFail || a.PrometheusAddress() != "http://prom:9090" {
		t.Errorf("analysis: %v %d %s %s", a.Every(), a.Limit(), a.OnNoData(), a.PrometheusAddress())
	}
}

func TestKeepVersions(t *testing.T) {
	if (&Static{}).KeepVersions() != 3 || (&Files{}).KeepVersions() != 3 {
		t.Error("default")
	}
	if (&Static{Keep: new(8)}).KeepVersions() != 8 || (&Files{Keep: new(1)}).KeepVersions() != 1 {
		t.Error("file")
	}
}

func TestJobDefaults(t *testing.T) {
	j := &Job{}
	if j.RunTimeout() != time.Minute || j.AlertThreshold() != 1 || j.Realert() != 24*time.Hour || j.Location() != time.UTC || j.Cron() != "" {
		t.Errorf("defaults: %v %d %v %v %q", j.RunTimeout(), j.AlertThreshold(), j.Realert(), j.Location(), j.Cron())
	}
	j = &Job{Schedule: "@every 10m", Timezone: "Europe/Paris", Timeout: D(10 * time.Minute), AlertAfter: new(3), RealertAfter: D(0)}
	if j.RunTimeout() != 10*time.Minute || j.AlertThreshold() != 3 || j.Realert() != 0 || j.Location().String() != "Europe/Paris" || j.Cron() != "@every 10m" {
		t.Errorf("file: %v %d %v %v %q", j.RunTimeout(), j.AlertThreshold(), j.Realert(), j.Location(), j.Cron())
	}
	if (&Job{Timezone: "Not/AZone"}).Location() != time.UTC {
		t.Error("an unknown timezone falls back to UTC (the file is refused before)")
	}
}

func TestBackupsDefaults(t *testing.T) {
	b := &Backups{}
	if b.RunTimeout() != 30*time.Minute || b.AlertThreshold() != 1 || b.Realert() != 24*time.Hour || b.Location() != time.UTC {
		t.Errorf("schedule: %v %d %v %v", b.RunTimeout(), b.AlertThreshold(), b.Realert(), b.Location())
	}
	if b.KeepCount() != 14 || b.KeepPreDeployCount() != 5 {
		t.Errorf("keep: %d %d", b.KeepCount(), b.KeepPreDeployCount())
	}
	b = &Backups{Schedule: "0 3 * * *", Timezone: "America/New_York", Timeout: D(time.Hour), AlertAfter: new(2), RealertAfter: D(time.Hour), Keep: new(60), KeepPreDeploy: new(0)}
	if b.RunTimeout() != time.Hour || b.AlertThreshold() != 2 || b.Realert() != time.Hour || b.Location().String() != "America/New_York" || b.Cron() != "0 3 * * *" {
		t.Errorf("schedule: %v %d %v %v %q", b.RunTimeout(), b.AlertThreshold(), b.Realert(), b.Location(), b.Cron())
	}
	if b.KeepCount() != 60 || b.KeepPreDeployCount() != 0 {
		t.Errorf("keep: %d %d", b.KeepCount(), b.KeepPreDeployCount())
	}
}

func TestDatabaseDefaults(t *testing.T) {
	d := &Database{}
	if d.PortNumber() != 5432 || d.NetworkMode() != "host" {
		t.Errorf("%d %s", d.PortNumber(), d.NetworkMode())
	}
	d = &Database{Port: 5433, Network: "shop_net"}
	if d.PortNumber() != 5433 || d.NetworkMode() != "shop_net" {
		t.Errorf("%d %s", d.PortNumber(), d.NetworkMode())
	}
}

func TestBuildDefaults(t *testing.T) {
	b := &Build{}
	if b.TimeoutFor() != 15*time.Minute || b.MemoryBytes() != 2<<30 || b.CPUCount() != 2 || b.MaxSourceBytes() != 512<<20 {
		t.Errorf("limits: %v %d %v %d", b.TimeoutFor(), b.MemoryBytes(), b.CPUCount(), b.MaxSourceBytes())
	}
	if b.DockerfilePath() != "Dockerfile" || b.ContextDir() != "." || !b.SPAEnabled() || b.NodeVersion() != "22" || b.OutputDirectory() != "dist" {
		t.Errorf("paths: %s %s %v %s %s", b.DockerfilePath(), b.ContextDir(), b.SPAEnabled(), b.NodeVersion(), b.OutputDirectory())
	}
	if !reflect.DeepEqual(b.SourceHostList(), []string{"api.github.com", "codeload.github.com"}) {
		t.Errorf("hosts: %v", b.SourceHostList())
	}
	b.SourceHostList()[0] = "evil.example.com"
	if DefaultSourceHosts()[0] != "api.github.com" {
		t.Error("the default hosts are shared")
	}

	b = &Build{Preset: PresetNextJS, Timeout: D(time.Minute), Memory: S(512 << 20), CPUs: new(0.5), MaxSource: S(1 << 20), Context: "web", SourceHosts: []string{"git.example.com"}, Node: "20", SPA: new(false), OutputDir: "build"}
	if b.TimeoutFor() != time.Minute || b.MemoryBytes() != 512<<20 || b.CPUCount() != 0.5 || b.MaxSourceBytes() != 1<<20 {
		t.Errorf("limits: %v %d %v %d", b.TimeoutFor(), b.MemoryBytes(), b.CPUCount(), b.MaxSourceBytes())
	}
	if b.DockerfilePath() != PresetDockerfile || b.ContextDir() != "web" || b.SPAEnabled() || b.NodeVersion() != "20" || b.OutputDirectory() != "build" {
		t.Errorf("paths: %s %s %v %s %s", b.DockerfilePath(), b.ContextDir(), b.SPAEnabled(), b.NodeVersion(), b.OutputDirectory())
	}
	if !reflect.DeepEqual(b.SourceHostList(), []string{"git.example.com"}) {
		t.Errorf("hosts: %v", b.SourceHostList())
	}
	if got := (&Build{Dockerfile: "docker/Prod.Dockerfile"}).DockerfilePath(); got != "docker/Prod.Dockerfile" {
		t.Errorf("dockerfile: %s", got)
	}
}

func TestPresets(t *testing.T) {
	if !reflect.DeepEqual(Presets, []string{"nextjs", "node", "vite", "static", "python", "go", "php"}) {
		t.Fatalf("presets: %v", Presets)
	}
	for _, p := range Presets {
		if !ValidPreset(p) || len(PresetOptions(p)) == 0 {
			t.Errorf("%s is not described", p)
		}
	}
	if ValidPreset("") || ValidPreset("rails") || PresetOptions("rails") != nil {
		t.Error("only the presets are presets")
	}
	opts := map[string][]string{
		"nextjs": {"install", "build_command", "start", "node", "standalone", "keep"},
		"node":   {"install", "build_command", "start", "node", "keep"},
		"vite":   {"install", "build_command", "output_dir", "node", "spa"},
		"static": {"install", "build_command", "output_dir", "node", "spa"},
		"python": {"install", "build_command", "start", "python", "keep"},
		"php":    {"install", "build_command", "start", "php", "node", "output_dir", "keep"},
		"go":     {"install", "build_command", "start", "keep"},
	}
	for p, want := range opts {
		if !reflect.DeepEqual(PresetOptions(p), want) {
			t.Errorf("%s options: %v", p, PresetOptions(p))
		}
	}
	for _, c := range []struct {
		preset   string
		declared int
		want     int
	}{{"nextjs", 0, 3000}, {"node", 0, 3000}, {"vite", 0, 8080}, {"static", 0, 8080}, {"python", 0, 8080}, {"go", 0, 8080}, {"vite", 5173, 5173}, {"nextjs", 4000, 4000}} {
		if got := PresetPort(c.preset, c.declared); got != c.want {
			t.Errorf("PresetPort(%s, %d) = %d, want %d", c.preset, c.declared, got, c.want)
		}
	}
	// A static site is only served, unless it is given a build command.
	if (&Build{Preset: PresetStatic}).HasBuildStage() || !(&Build{Preset: PresetStatic, BuildCommand: "make"}).HasBuildStage() || !(&Build{Preset: PresetVite}).HasBuildStage() || !(&Build{Preset: PresetNode}).HasBuildStage() {
		t.Error("build stage")
	}
}

func TestPreviewDefaults(t *testing.T) {
	var e *Env
	if e.PreviewTTL() != 168*time.Hour || e.PreviewMax() != 5 {
		t.Errorf("nil env: %v %d", e.PreviewTTL(), e.PreviewMax())
	}
	e = &Env{TTL: D(72 * time.Hour), Max: new(2)}
	if e.PreviewTTL() != 72*time.Hour || e.PreviewMax() != 2 {
		t.Errorf("file: %v %d", e.PreviewTTL(), e.PreviewMax())
	}
	for n, ok := range map[int]bool{0: false, -1: false, 1: true, 999999: true, 1000000: false} {
		if ValidPreviewNumber(n) != ok {
			t.Errorf("ValidPreviewNumber(%d) = %v", n, !ok)
		}
	}
}

func TestPlatformDefaults(t *testing.T) {
	for _, s := range []*Server{nil, {}, {Platform: &Platform{}}} {
		if s.ProxyAdmin() != "http://127.0.0.1:2019" || s.Allows(AllowHostSteps) {
			t.Errorf("proxy admin %s", s.ProxyAdmin())
		}
		if got := s.PostgresSettings(); got != (DatabaseServerSettings{Version: 16, Port: 5442, Memory: 512 << 20}) {
			t.Errorf("postgres: %+v", got)
		}
		if p, q := s.BuildQueue(); p != 1 || q != 20 {
			t.Errorf("queue: %d %d", p, q)
		}
		want := BuildCeilings{CPUs: 256, Timeout: time.Hour, MaxSource: 8 << 30, SourceHosts: []string{"api.github.com", "codeload.github.com"}, KeepImages: 3}
		if got := s.BuildCeilings(); !reflect.DeepEqual(got, want) {
			t.Errorf("ceilings: %+v", got)
		}
		if got := s.RetentionPolicy(); got != (RetentionPolicy{Deployments: 200, Logs: 30 * 24 * time.Hour, Artifacts: 14 * 24 * time.Hour, Stats: 24 * time.Hour}) {
			t.Errorf("retention: %+v", got)
		}
	}
}

func TestPlatformValuesOfTheFileWin(t *testing.T) {
	src := `schema: 2
server: node-a
platform:
  allow: [host_steps]
  proxy: {admin: "http://caddy:2019"}
  postgres: {version: 17, port: 5500, memory: 1g}
  builds: {parallel: 2, queue: 0}
  build_limits: {memory: 4g, cpus: 4, timeout: 30m, max_source: 1g, source_hosts: [git.example.com], host_network: true, keep_images: 5}
  retention: {deployments: 10, logs: 2d, artifacts: 3h, stats: 1h}
`
	s, is := ParseServer([]byte(src), "server.yaml")
	if s == nil {
		t.Fatal(is)
	}
	if s.ProxyAdmin() != "http://caddy:2019" || !s.Allows(AllowHostSteps) || s.Allows(AllowDockerSocket) {
		t.Errorf("proxy/allow: %s", s.ProxyAdmin())
	}
	if got := s.PostgresSettings(); got != (DatabaseServerSettings{Version: 17, Port: 5500, Memory: 1 << 30}) {
		t.Errorf("postgres: %+v", got)
	}
	if p, q := s.BuildQueue(); p != 2 || q != 0 {
		t.Errorf("queue: %d %d", p, q)
	}
	want := BuildCeilings{Memory: 4 << 30, CPUs: 4, Timeout: 30 * time.Minute, MaxSource: 1 << 30, SourceHosts: []string{"git.example.com"}, HostNetwork: true, KeepImages: 5}
	if got := s.BuildCeilings(); !reflect.DeepEqual(got, want) {
		t.Errorf("ceilings: %+v", got)
	}
	if got := s.RetentionPolicy(); got != (RetentionPolicy{Deployments: 10, Logs: 48 * time.Hour, Artifacts: 3 * time.Hour, Stats: time.Hour}) {
		t.Errorf("retention: %+v", got)
	}
}

func TestNotificationDefaults(t *testing.T) {
	var n *ServerNotifications
	for _, n := range []*ServerNotifications{n, {}} {
		if n.DiskAlertPercent() != 85 || n.MemoryAlertPercent() != 90 || n.CertWarnDaysBefore() != 14 || n.CooldownFor() != 5*time.Minute {
			t.Errorf("thresholds: %d %d %d %v", n.DiskAlertPercent(), n.MemoryAlertPercent(), n.CertWarnDaysBefore(), n.CooldownFor())
		}
		if !reflect.DeepEqual(n.EventList(), DefaultEvents()) {
			t.Errorf("events: %v", n.EventList())
		}
	}
	for _, e := range DefaultEvents() {
		if !contains(KnownEvents(), e) {
			t.Errorf("default event %s is not a known event", e)
		}
	}
	if contains(DefaultEvents(), "deployment.succeeded") {
		t.Error("a routine success is not a default event")
	}
	DefaultEvents()[0] = "changed"
	if DefaultEvents()[0] == "changed" {
		t.Error("the default events are shared")
	}
	n = &ServerNotifications{Events: []string{}, Thresholds: &Thresholds{DiskPercent: new(70), MemoryPercent: new(80), CertWarnDays: new(30)}, Cooldown: D(time.Hour)}
	if len(n.EventList()) != 0 || n.DiskAlertPercent() != 70 || n.MemoryAlertPercent() != 80 || n.CertWarnDaysBefore() != 30 || n.CooldownFor() != time.Hour {
		t.Errorf("file: %v %d %d %d %v", n.EventList(), n.DiskAlertPercent(), n.MemoryAlertPercent(), n.CertWarnDaysBefore(), n.CooldownFor())
	}
}

// The defaults of a file that was read: nothing the examples leave out may be zero.
func TestDefaultsOnParsedExamples(t *testing.T) {
	ps, is := ParseProjects(readExample(t, "projects/shop.yaml"), "shop.yaml")
	if ps == nil {
		t.Fatal(is)
	}
	web := ps[0].Services["web"].Spec.(*Container)
	if web.Run.Stop() != 10*time.Second || web.Run.Health.Wait() != 90*time.Second || web.Run.Health.Stable() != 10*time.Second {
		t.Errorf("web: %v %v %v", web.Run.Stop(), web.Run.Health.Wait(), web.Run.Health.Stable())
	}
	if web.Run.SoakFor(web.Run.EffectiveStrategy(true)) != 30*time.Second || web.Run.Canary.HoldFor() != 5*time.Minute {
		t.Errorf("soak/canary: %v %v", web.Run.SoakFor(StrategySwitch), web.Run.Canary.HoldFor())
	}
	db := ps[0].Services["db"].Spec.(*Database)
	if db.Backups.KeepCount() != 60 || db.Backups.KeepPreDeployCount() != 5 || db.Backups.RunTimeout() != 30*time.Minute {
		t.Errorf("backups: %d %d %v", db.Backups.KeepCount(), db.Backups.KeepPreDeployCount(), db.Backups.RunTimeout())
	}
	job := ps[0].Services["purge-analytics"].Spec.(*Job)
	if job.AlertThreshold() != 2 || job.RunTimeout() != time.Minute || job.Cron() != "0 4 * * *" {
		t.Errorf("job: %d %v %s", job.AlertThreshold(), job.RunTimeout(), job.Cron())
	}
}

func TestImagesAreLookedAtOnlyWhenTheFileAsks(t *testing.T) {
	for _, c := range []struct {
		key  string
		read func(*Server) (time.Duration, bool)
	}{
		{"image_scan", (*Server).ImageScanEvery},
		{"image_updates", (*Server).ImageUpdatesEvery},
	} {
		for platform, want := range map[string]time.Duration{
			"":                              0,
			"platform: {" + c.key + ": {}}": 24 * time.Hour,
			"platform: {" + c.key + ": {every: 12h}}": 12 * time.Hour,
		} {
			s := &Server{}
			if err := yaml.Unmarshal([]byte("schema: 2\nserver: a\n"+platform), s); err != nil {
				t.Fatal(err)
			}
			if every, on := c.read(s); every != want || on != (want > 0) {
				t.Errorf("%q: %v %v", platform, every, on)
			}
		}
	}
}
