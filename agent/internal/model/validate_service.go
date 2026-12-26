package model

import (
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/schedule"
)

// Limits of the model.
const (
	MaxStepTimeout = time.Hour
	MaxJobTimeout  = time.Hour
	MaxRetries     = 10
)

var (
	imagePattern   = regexp.MustCompile(`^[a-z0-9]+([._-][a-z0-9]+)*(:[0-9]+)?(/[a-z0-9]+([._-][a-z0-9]+)*)*(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?$`)
	publishPattern = regexp.MustCompile(`^((\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):)?\d{1,5}:\d{1,5}(/(tcp|udp))?$`)
	// vulnerabilityPattern is the shape of a public name of a vulnerability: CVE-2026-1234, GHSA-xxxx-xxxx-xxxx, and
	// those of the distributions (DSA-5000-1, RHSA-2026:1234, TEMP-0290435-0B57B5).
	vulnerabilityPattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]*(-[A-Za-z0-9._:]+)+$`)
	keptRe               = regexp.MustCompile(`^[A-Za-z0-9_.@+-]+(/[A-Za-z0-9_.@+-]+)*/?$`)
	pythonRe             = regexp.MustCompile(`^3\.\d{1,2}$`)
	phpRe                = regexp.MustCompile(`^8\.[2-9]$`)
	platformRe           = regexp.MustCompile(`^linux/(amd64|arm64|arm/v7|386)$`)
	workflowRe           = regexp.MustCompile(`^[A-Za-z0-9_.-]+\.ya?ml$`)
	restartPolicy        = []string{"", "no", "always", "unless-stopped", "on-failure"}
)

// service checks one service in the scope of its environment.
func (v *val) service(s *Service, sc *scope, keys []any) {
	if s == nil || s.Spec == nil {
		return
	}
	c := s.Common()
	if c.Kind != s.Kind {
		v.fail(CodeSchema, append(slices.Clone(keys), "kind"), "kind %q does not match the service", c.Kind)
	}
	if !ValidName(s.Name) {
		v.fail(CodeBadValue, keys, "service name %q must be lowercase letters, digits, '-' or '_' (at most 63 characters)", s.Name)
	}
	v.common(c, sc, keys)
	switch sp := s.Spec.(type) {
	case *Container:
		v.container(sp, s, sc, keys)
	case *Static:
		v.static(sp, sc, keys)
	case *Files:
		v.files(sp, sc, keys)
	case *Job:
		v.job(sp, sc, keys)
	case *Database:
		v.database(sp, sc, keys)
	}
}

func (v *val) common(c *Common, sc *scope, keys []any) {
	for i, sec := range c.Secrets {
		at := append(slices.Clone(keys), "secrets", i)
		v.secretName(sec, at)
		if !sc.secrets[sec] {
			v.fail(CodeReference, at, "secret %q is not declared: add it to the project's `secrets:`", sec)
		}
	}
	for name := range c.Env {
		if !envNamePattern.MatchString(name) {
			v.fail(CodeBadValue, append(slices.Clone(keys), "env", name), "%q is not a variable name", name)
		}
	}
	if c.EnvFile != "" && !strings.HasPrefix(c.EnvFile, "/") {
		v.fail(CodeBadValue, append(slices.Clone(keys), "env_file"), "env_file must be an absolute path on the server")
	}
	if c.Server != "" && !ValidName(c.Server) {
		v.fail(CodeBadValue, append(slices.Clone(keys), "server"), "server name %q must be lowercase letters, digits, '-' or '_'", c.Server)
	}
	for i, a := range c.Accepts {
		if _, ok := ConnectionTypeByName(a); !ok {
			v.fail(CodeUnknown, append(slices.Clone(keys), "accepts", i), "unknown connection type %q (known: %s)", a, connectionTypeNames())
		}
	}
	if c.Gate != "" && c.Gate != "manual" {
		v.fail(CodeBadValue, append(slices.Clone(keys), "gate"), "gate must be \"manual\"")
	}
	v.approvals(c.Gate, c.Approvals, c.SelfApproval, keys)
	v.triggers(c.On, c, append(slices.Clone(keys), "on"))
	name, _ := keys[len(keys)-1].(string)
	v.uses(c.Uses, sc, sc.services[name], append(slices.Clone(keys), "uses"))
	v.envConflicts(c, sc, keys)
}

// approvals checks who must let a gated deployment go; keys is where the gate is.
func (v *val) approvals(gate string, n *int, self *bool, keys []any) {
	at := func(key string) []any { return append(slices.Clone(keys), key) }
	if n != nil && (*n < 1 || *n > MaxApprovals) {
		v.fail(CodeBadValue, at("approvals"), "approvals must be between 1 and %d", MaxApprovals)
	}
	if gate != "" {
		return
	}
	if n != nil {
		v.fail(CodeConflict, at("approvals"), "approvals counts who lets a gated deployment go: add `gate: manual`")
	}
	if self != nil {
		v.fail(CodeConflict, at("self_approval"), "self_approval is about a gated deployment: add `gate: manual`")
	}
}

func (v *val) triggers(t *Triggers, c *Common, keys []any) {
	if t == nil {
		return
	}
	if t.Push != nil {
		for i, b := range t.Push.Branches {
			if strings.TrimSpace(b) == "" {
				v.fail(CodeBadValue, append(slices.Clone(keys), "push", "branches", i), "a branch name must not be empty")
			}
		}
		for i, g := range t.Push.Paths {
			v.glob(g, append(slices.Clone(keys), "push", "paths", i))
		}
	}
	if t.Workflow != "" && !workflowRe.MatchString(t.Workflow) {
		v.fail(CodeBadValue, append(slices.Clone(keys), "workflow"), "workflow %q must be the file name of a workflow, such as ci.yml", t.Workflow)
	}
	if t.PullRequest && c.Kind != "container" && c.Kind != "static" && c.Kind != "files" {
		v.fail(CodeBadValue, append(slices.Clone(keys), "pull_request"), "pull_request previews exist for container, static and files services, not %s", c.Kind)
	}
	if c.Kind == "database" && (t.Push != nil || t.Tag != "" || t.Workflow != "") {
		v.fail(CodeBadValue, keys, "a database is not deployed by a push or a tag")
	}
	if t.Watch && c.Kind != "static" && c.Kind != "files" {
		v.fail(CodeBadValue, append(slices.Clone(keys), "watch"), "watch publishes the files of a static or files service, not a %s: put it in the `on` of such a service", c.Kind)
	}
	if t.ImageUpdate != nil {
		v.imageUpdate(t.ImageUpdate, c, append(slices.Clone(keys), "image_update"))
	}
}

func (v *val) imageUpdate(u *ImageUpdateTrigger, c *Common, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	if c.Kind != "container" {
		v.fail(CodeBadValue, keys, "image_update deploys a newer image of a container, not of a %s", c.Kind)
	}
	switch u.Policy {
	case UpdateDigest, UpdatePatch, UpdateMinor:
	case "":
		v.fail(CodeRequired, keys, "say how far an update may go by itself: policy digest, patch or minor")
	default:
		v.fail(CodeBadValue, at("policy"), "policy must be digest, patch or minor")
	}
	if u.MinAge != nil && u.MinAge.Std() < 0 {
		v.fail(CodeBadValue, at("min_age"), "min_age must not be negative")
	}
	w := u.Window
	if w == nil {
		return
	}
	if _, err := w.Parse(); err != nil {
		v.fail(CodeBadValue, at("window"), "%v", err)
	}
}

// Parse reads the window.
func (w *UpdateWindow) Parse() (schedule.Window, error) {
	loc, err := time.LoadLocation(w.Timezone) // "" is UTC
	if err != nil {
		return schedule.Window{}, fmt.Errorf("unknown timezone %q", w.Timezone)
	}
	return schedule.ParseWindow(w.Days, w.From, w.To, loc)
}

// watch checks `on: {watch: true}` of a static or files service: it publishes the files of the project's source directory
// as they are, so the directory must exist in the file and no step may make the files.
func (v *val) watch(c *Common, sc *scope, hasSteps bool, keys []any) {
	if c.On == nil || !c.On.Watch {
		return
	}
	at := append(slices.Clone(keys), "on", "watch")
	switch {
	case sc.p.Source == nil || sc.p.Source.Dir == "":
		v.fail(CodeRequired, at, "watch publishes the project's source directory: set source.dir")
	case hasSteps:
		v.fail(CodeConflict, at, "watch publishes the files of source.dir as they are: a service whose steps make its files is deployed by a push or on demand")
	}
}

// glob checks a path glob of a trigger or a publication: relative, no "..".
func (v *val) glob(g string, keys []any) {
	switch {
	case strings.TrimSpace(g) == "":
		v.fail(CodeBadValue, keys, "a path pattern must not be empty")
	case strings.HasPrefix(g, "/"):
		v.fail(CodeBadValue, keys, "path pattern %q must be relative to the repository", g)
	case slices.Contains(strings.Split(g, "/"), ".."):
		v.fail(CodeBadValue, keys, "path pattern %q must not contain ..", g)
	}
}

// ---- container ------------------------------------------------------------------------------------------------------

// replicas checks several copies of a container on one server: each has its own port, and the new ones start before the
// old ones stop.
func (v *val) replicas(c *Container, run *Run, at func(...any) []any) {
	switch run.Balance {
	case "", BalanceLeastConn, BalanceRoundRobin, BalanceSticky:
	default:
		v.fail(CodeBadValue, at("run", "balance"), "balance must be least_conn, round_robin or sticky")
	}
	n := c.Copies()
	if n < 1 || n > MaxReplicas {
		v.fail(CodeBadValue, at("replicas"), "replicas must be between 1 and %d (`enabled: false` stops a service)", MaxReplicas)
	}
	if n <= 1 {
		return
	}
	switch {
	case c.Self:
		v.fail(CodeConflict, at("replicas"), "the dashboard runs as one container: it keeps its data in a file of its own")
	case run.Network == "host":
		v.fail(CodeConflict, at("replicas"), "replicas would all listen on the same port of the host network: give the service a network of its own and its `run.port`")
	case len(run.Publish) > 0:
		v.fail(CodeConflict, at("replicas"), "publish maps fixed host ports, which several containers cannot share: remove publish and give `run.port`, which gets a port of its own in each")
	case run.Order == OrderStopFirst:
		v.fail(CodeConflict, at("replicas"), "stop_first never runs two containers of the service at once: remove `run.order`, or keep one replica")
	}
}

func (v *val) container(c *Container, s *Service, sc *scope, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	if c.Image == "" && c.Build == nil {
		v.fail(CodeRequired, keys, "a container needs an `image` or a `build`")
	}
	if c.Image != "" && !imagePattern.MatchString(c.Image) {
		v.fail(CodeBadValue, at("image"), "image %q must be a repository, with an optional :tag (the tag deployed when none is asked for); use a deploy request for a digest", c.Image)
	}
	if c.Build != nil {
		v.build(c.Build, at("build"))
	}
	v.keptVolume(c, sc, keys)
	if c.On != nil && c.On.ImageUpdate != nil && (c.Image == "" || c.Build != nil) {
		v.fail(CodeConflict, at("on", "image_update"), "image_update takes the newer image of a registry: this service is built from source")
	}
	run := c.Run
	if run == nil {
		run = &Run{}
	}
	strategy := run.Strategy
	switch strategy {
	case "", "switch", "replace":
	default:
		v.fail(CodeBadValue, at("run", "strategy"), "strategy must be switch or replace")
	}
	routed := sc.routed[s.Name]
	if strategy == "" && routed {
		strategy = "switch"
	}
	hasPort := run.Port.Container > 0 || len(run.Port.Host) > 0
	switch strategy {
	case "switch":
		if !hasPort {
			v.fail(CodeRequired, at("run", "port"), "a service switched behind the proxy needs `run.port`: the port it listens on")
		}
		if len(run.Publish) > 0 {
			v.fail(CodeConflict, at("run", "publish"), "publish maps fixed host ports, which two versions side by side cannot share: use strategy replace, or remove publish")
		}
		if run.Order != "" {
			v.fail(CodeConflict, at("run", "order"), "order applies to strategy replace; a switch always starts the new version first")
		}
	default:
		if run.Drain != nil || run.Soak != nil || run.Canary != nil {
			v.fail(CodeConflict, at("run"), "drain, soak and canary need strategy switch (the old version must keep serving while the new one is watched)")
		}
	}
	switch run.Order {
	case "", "start_first", "stop_first":
	default:
		v.fail(CodeBadValue, at("run", "order"), "order must be start_first or stop_first")
	}
	if run.Order == "start_first" && (len(run.Publish) > 0 || len(run.Port.Host) > 0) {
		v.fail(CodeConflict, at("run", "order"), "start_first runs two versions at once, which fixed host ports cannot allow: use stop_first, or `port` with strategy switch")
	}
	v.replicas(c, run, at)
	if routed && !hasPort && len(run.Publish) == 0 {
		v.fail(CodeRequired, at("run", "port"), "a route reaches this service: give its port in `run.port`")
	}
	if run.Port.Container < 0 || run.Port.Container > 65535 {
		v.fail(CodeBadValue, at("run", "port"), "port must be between 1 and 65535")
	}
	for i, p := range run.Port.Host {
		if p < 1 || p > 65535 {
			v.fail(CodeBadValue, at("run", "port", "host", i), "port must be between 1 and 65535")
		}
	}
	if len(run.Port.Host) > 0 && len(run.Port.Host) != 2 {
		v.fail(CodeBadValue, at("run", "port", "host"), "host ports are the two ports the service alternates between")
	}
	if len(run.Port.Host) > 0 && run.Network != "host" {
		v.fail(CodeConflict, at("run", "port", "host"), "host ports are for a service on the host network (`network: host`)")
	}
	if run.Port.Env != "" && !envNamePattern.MatchString(run.Port.Env) {
		v.fail(CodeBadValue, at("run", "port", "env"), "%q is not a variable name", run.Port.Env)
	}
	for i, p := range run.Publish {
		if !publishPattern.MatchString(p) {
			v.fail(CodeBadValue, at("run", "publish", i), "publish %q must be [hostip:]hostport:containerport[/proto]", p)
		}
	}
	for i, vol := range run.Volumes {
		v.volume(vol, sc, at("run", "volumes", i))
	}
	if !slices.Contains(restartPolicy, run.Restart) {
		v.fail(CodeBadValue, at("run", "restart"), "restart must be no, always, unless-stopped or on-failure")
	}
	if h := run.Health; h != nil {
		v.health(h, at("run", "health"))
	}
	for _, d := range []struct {
		name string
		val  *Duration
	}{{"stop_timeout", run.StopTimeout}, {"drain", run.Drain}, {"soak", run.Soak}} {
		if d.val != nil && d.val.Std() < 0 {
			v.fail(CodeBadValue, at("run", d.name), "%s must not be negative", d.name)
		}
	}
	if ca := run.Canary; ca != nil {
		prev := 0
		if len(ca.Steps) == 0 {
			v.fail(CodeRequired, at("run", "canary", "steps"), "a canary needs steps: the shares of visitors, such as [10, 50]")
		}
		for i, st := range ca.Steps {
			if st <= prev || st >= 100 {
				v.fail(CodeBadValue, at("run", "canary", "steps", i), "canary steps must grow and stay between 1 and 99")
			}
			prev = st
		}
	}
	for i, ve := range run.Verify {
		if !strings.HasPrefix(ve.Path, "/") {
			v.fail(CodeBadValue, at("run", "verify", i, "path"), "a verified path starts with /")
		}
		if ve.Status != 0 && (ve.Status < 100 || ve.Status > 599) {
			v.fail(CodeBadValue, at("run", "verify", i, "status"), "status must be an HTTP status code")
		}
	}
	if a := run.Analysis; a != nil {
		if !validURL(a.Address) {
			v.fail(CodeBadValue, at("run", "analysis", "address"), "address must be the http(s) URL of Prometheus")
		}
		if len(a.Metrics) == 0 {
			v.fail(CodeRequired, at("run", "analysis", "metrics"), "an analysis needs at least one metric")
		}
		for i, m := range a.Metrics {
			if m.Name == "" || m.Query == "" {
				v.fail(CodeRequired, at("run", "analysis", "metrics", i), "a metric needs a name and a query")
			}
			if m.Min == nil && m.Max == nil {
				v.fail(CodeRequired, at("run", "analysis", "metrics", i), "a metric needs a min or a max")
			}
		}
		if a.NoData != "" && !slices.Contains([]string{"pass", "fail", "ignore"}, a.NoData) {
			v.fail(CodeBadValue, at("run", "analysis", "no_data"), "no_data must be pass, fail or ignore")
		}
		if run.Canary == nil && run.Soak == nil && strategy == "switch" {
			v.warn(CodeBadValue, at("run", "analysis"), "an analysis is only evaluated during the soak: with soak 0s it never runs")
		}
	}
	if vu := run.Vulnerabilities; vu != nil {
		v.vulnerabilities(vu, at("run", "vulnerabilities"))
	}
	if r := run.Resources; r != nil {
		if r.Memory != nil && r.Memory.Bytes() <= 0 {
			v.fail(CodeBadValue, at("run", "resources", "memory"), "memory must be positive")
		}
		if r.CPUs != nil && *r.CPUs <= 0 {
			v.fail(CodeBadValue, at("run", "resources", "cpus"), "cpus must be positive")
		}
	}
	if run.Log != nil && run.Log.MaxFile != nil && *run.Log.MaxFile < 1 {
		v.fail(CodeBadValue, at("run", "log", "max_file"), "max_file must be at least 1")
	}
	if run.KeepImages != nil && (*run.KeepImages < 1 || *run.KeepImages > 100) {
		v.fail(CodeBadValue, at("run", "keep_images"), "keep_images must be between 1 and 100")
	}
	if d := c.Docker; d != nil {
		for _, p := range []struct{ name, val string }{{"pid", d.PID}, {"ipc", d.IPC}} {
			if p.val != "" && p.val != "host" && p.val != "private" && p.val != "shareable" {
				v.fail(CodeBadValue, at("docker", p.name), "%s must be host, private or shareable", p.name)
			}
		}
	}
	v.recipe(&c.Recipe, "container", sc, keys)
}

func (v *val) vulnerabilities(vu *Vulnerabilities, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	switch vu.Block {
	case "", BlockCritical, BlockHigh:
	default:
		v.fail(CodeBadValue, at("block"), "block must be critical or high")
	}
	switch vu.OnError {
	case "", OnErrorFail, OnErrorAllow:
	default:
		v.fail(CodeBadValue, at("on_error"), "on_error must be fail or allow")
	}
	if vu.OnError != "" && vu.Block == "" {
		v.warn(CodeBadValue, at("on_error"), "on_error only applies with block: nothing is refused without it")
	}
	seen := map[string]bool{}
	for i, ig := range vu.Ignore {
		switch id := strings.ToLower(ig.ID); {
		case id == "":
			v.fail(CodeRequired, at("ignore", i), "an ignored vulnerability needs its id, such as CVE-2026-1234")
		case len(id) > 64 || !vulnerabilityPattern.MatchString(ig.ID):
			v.fail(CodeBadValue, at("ignore", i, "id"), "%q is not the id of a vulnerability, such as CVE-2026-1234", ig.ID)
		case seen[id]:
			v.fail(CodeDuplicate, at("ignore", i, "id"), "%s is ignored twice", ig.ID)
		default:
			seen[id] = true
		}
		if strings.TrimSpace(ig.Reason) == "" {
			v.fail(CodeRequired, at("ignore", i), "say in `reason` why %s is accepted", ig.ID)
		}
		if ig.Until != "" {
			if _, err := time.Parse(time.DateOnly, ig.Until); err != nil {
				v.fail(CodeBadValue, at("ignore", i, "until"), "%q is not a date: write it as 2027-03-01", ig.Until)
			}
		}
	}
}

func (v *val) health(h *Health, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	n := 0
	if h.Path != "" {
		n++
	}
	if h.HTTP != nil {
		n++
	}
	if h.TCP != nil {
		n++
	}
	if len(h.Exec) > 0 {
		n++
	}
	if h.Docker {
		n++
	}
	if h.None {
		n++
	}
	if h.Heartbeat != nil {
		v.capability(FamProbe, "heartbeat", at("heartbeat"))
		n++
	}
	switch {
	case n > 1:
		v.fail(CodeConflict, keys, "health takes exactly one probe: path (or http), tcp, exec, docker, none")
	case n == 0:
		v.fail(CodeRequired, keys, "health needs a probe: path (or http), tcp, exec, docker, none")
	}
	if h.Path != "" && !strings.HasPrefix(h.Path, "/") {
		v.fail(CodeBadValue, at("path"), "health path starts with /")
	}
	if h.HTTP != nil {
		if !strings.HasPrefix(h.HTTP.Path, "/") {
			v.fail(CodeBadValue, at("http", "path"), "health path starts with /")
		}
		if h.HTTP.Status != 0 && (h.HTTP.Status < 100 || h.HTTP.Status > 599) {
			v.fail(CodeBadValue, at("http", "status"), "status must be an HTTP status code")
		}
	}
	if h.TCP != nil && (h.TCP.Port < 1 || h.TCP.Port > 65535) {
		v.fail(CodeBadValue, at("tcp", "port"), "port must be between 1 and 65535")
	}
	for _, d := range []struct {
		name string
		val  *Duration
	}{{"timeout", h.Timeout}, {"stable_after", h.StableAfter}, {"interval", h.Interval}} {
		if d.val != nil && d.val.Std() < 0 {
			v.fail(CodeBadValue, at(d.name), "%s must not be negative", d.name)
		}
	}
	if h.Timeout != nil && h.Timeout.Std() < time.Second {
		v.fail(CodeBadValue, at("timeout"), "timeout must be at least 1s")
	}
	if h.Retries != nil && *h.Retries < 1 {
		v.fail(CodeBadValue, at("retries"), "retries must be at least 1")
	}
}

func (v *val) volume(spec string, sc *scope, keys []any) {
	parts := strings.Split(spec, ":")
	if len(parts) < 2 || len(parts) > 3 {
		v.fail(CodeBadValue, keys, "volume %q must be source:target[:mode]", spec)
		return
	}
	src, dst := parts[0], parts[1]
	if !strings.HasPrefix(dst, "/") {
		v.fail(CodeBadValue, keys, "the target of volume %q must be an absolute path in the container", spec)
	}
	if len(parts) == 3 && !slices.Contains([]string{"ro", "rw", "z", "Z"}, parts[2]) {
		v.fail(CodeBadValue, keys, "the mode of volume %q must be ro or rw", spec)
	}
	switch {
	case strings.HasPrefix(src, "/"):
		// a bind mount of a host path
	case ValidName(src):
		if !sc.volumes[src] {
			v.fail(CodeReference, keys, "volume %q is not declared: add it to `resources.volumes`", src)
		}
	default:
		v.fail(CodeBadValue, keys, "the source of volume %q is a declared volume name or an absolute path", spec)
	}
}

// build checks a build block.
func (v *val) build(b *Build, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	if b.Preset != "" {
		if !ValidPreset(b.Preset) {
			v.fail(CodeUnknown, at("preset"), "unknown preset %q (available: %s)", b.Preset, strings.Join(Presets, ", "))
		}
		if b.Dockerfile != "" {
			v.fail(CodeConflict, at("dockerfile"), "a preset writes the Dockerfile: use a preset or a dockerfile, not both")
		}
	} else {
		for key, set := range map[string]bool{"install": b.Install != "", "build_command": b.BuildCommand != "", "start": b.Start != "", "output_dir": b.OutputDir != "",
			"node": b.Node != "", "python": b.Python != "", "php": b.PHP != "", "spa": b.SPA != nil, "standalone": b.Standalone, "keep": len(b.Keep) > 0} {
			if set {
				v.fail(CodeConflict, at(key), "%s tunes a preset: set `preset` or remove it", key)
			}
		}
	}
	v.kept(b, at)
	if b.Python != "" && !pythonRe.MatchString(b.Python) {
		v.fail(CodeBadValue, at("python"), "python is a version such as \"3.13\"")
	}
	if b.PHP != "" && !phpRe.MatchString(b.PHP) {
		v.fail(CodeBadValue, at("php"), "php is a version such as \"8.4\", 8.2 or later")
	}
	for _, p := range []struct{ name, val string }{{"context", b.Context}, {"dockerfile", b.Dockerfile}} {
		if p.val != "" && (strings.HasPrefix(p.val, "/") || slices.Contains(strings.Split(path.Clean(p.val), "/"), "..")) {
			v.fail(CodeBadValue, at(p.name), "%s must stay inside the repository", p.name)
		}
	}
	if b.Platform != "" && !platformRe.MatchString(b.Platform) {
		v.fail(CodeBadValue, at("platform"), "platform must be linux/amd64 or linux/arm64")
	}
	if b.Timeout != nil && (b.Timeout.Std() <= 0 || b.Timeout.Std() > MaxStepTimeout) {
		v.fail(CodeBadValue, at("timeout"), "timeout must be between 1s and 1h")
	}
	if b.CPUs != nil && *b.CPUs <= 0 {
		v.fail(CodeBadValue, at("cpus"), "cpus must be positive")
	}
	if b.On != "" && !ValidName(b.On) {
		v.fail(CodeBadValue, at("on"), "on names the server that builds")
	}
	for name := range b.Args {
		if !envNamePattern.MatchString(name) {
			v.fail(CodeBadValue, at("args", name), "%q is not a build argument name", name)
		}
	}
}

// kept checks the paths of `keep`: the image makes a link of each, so none may be inside another.
func (v *val) kept(b *Build, at func(...any) []any) {
	if len(b.Keep) > 0 && ValidPreset(b.Preset) && !slices.Contains(presetOptions[b.Preset], "keep") {
		v.fail(CodeConflict, at("keep"), "the preset %s makes files that nginx serves: nothing in its container writes any", b.Preset)
	}
	for i, p := range b.Keep {
		if parts := strings.Split(p, "/"); !keptRe.MatchString(p) || slices.Contains(parts, "..") || slices.Contains(parts, ".") {
			v.fail(CodeBadValue, at("keep", i), "%q is not the path of a file (data/app.db) or of a folder (uploads/) of the project, without spaces", p)
			continue
		}
		for _, other := range b.Keep[:i] {
			a, c := strings.TrimSuffix(p, "/")+"/", strings.TrimSuffix(other, "/")+"/"
			if strings.HasPrefix(a, c) || strings.HasPrefix(c, a) {
				v.fail(CodeConflict, at("keep", i), "%s and %s are the same files: keep the larger of the two", p, other)
			}
		}
	}
}

// keptVolume checks that the files a container keeps have a volume to be in. A generated environment inherits none: its files go
// with it.
func (v *val) keptVolume(c *Container, sc *scope, keys []any) {
	if c.Build == nil || len(c.Build.Keep) == 0 || sc.previews {
		return
	}
	if c.Run != nil {
		for _, vol := range c.Run.Volumes {
			if parts := strings.Split(vol, ":"); len(parts) > 1 && strings.TrimSuffix(parts[1], "/") == KeptDir && !slices.Contains(parts[2:], "ro") {
				return
			}
		}
	}
	v.fail(CodeRequired, append(slices.Clone(keys), "build", "keep"), "kept files need a volume at %s: add volumes: [\"data:%s\"] to `run`, and data: {} to `resources.volumes`", KeptDir, KeptDir)
}

// ---- recipes, steps, publication --------------------------------------------------------------------------------------

func (v *val) recipe(r *Recipe, kind string, sc *scope, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	own := kind == "container"
	v.steps(r.BeforeBuild, sc, at("before_build"), false)
	v.steps(r.BeforeActivate, sc, at("before_activate"), own)
	v.steps(r.AfterActivate, sc, at("after_activate"), own)
	for part, list := range map[string][]Step{"before_build": r.BeforeBuild, "before_activate": r.BeforeActivate, "after_activate": r.AfterActivate} {
		for i := range list {
			if st := &list[i]; st.Rehearses() && (!own || part != "before_activate" || st.Run == nil || st.Run.Image.Build != "") {
				v.fail(CodeBadValue, at(part, i, "rehearse"), "only a command (`run`) of the before_activate of a container can be rehearsed")
			}
		}
	}
	for i, t := range r.Publish {
		pk := at("publish", i)
		if t.Target == "" {
			v.fail(CodeRequired, pk, "a publication needs a `target`")
			continue
		}
		if !v.capability(FamPublish, t.Target, append(slices.Clone(pk), "target")) {
			continue
		}
		if t.Target == "local" && kind == "container" {
			v.fail(CodeBadValue, pk, "a container is not published as files: use a static or files service")
		}
		if t.Connection != "" {
			typ, _, err := SplitConnection(t.Connection)
			if ct, ok := ConnectionTypeByName(typ); err != nil || !ok || !slices.Contains(ct.Slots, "publish") {
				v.fail(CodeBadValue, append(slices.Clone(pk), "connection"), "%q cannot be used to publish", t.Connection)
			}
		}
		for j, g := range t.From {
			v.glob(g, append(slices.Clone(pk), "from", j))
		}
	}
}

// steps checks a list of steps.
func (v *val) steps(list []Step, sc *scope, keys []any, ownImage bool) {
	seen := map[string]bool{}
	for i := range list {
		st := &list[i]
		at := append(slices.Clone(keys), i)
		if st.Name == "" {
			v.fail(CodeRequired, at, "a step needs a name")
		} else if seen[st.Name] {
			v.fail(CodeDuplicate, at, "two steps are named %q", st.Name)
		}
		seen[st.Name] = true
		v.action(&st.Action, sc, at, ownImage)
		if st.Timeout != nil && (st.Timeout.Std() <= 0 || st.Timeout.Std() > MaxStepTimeout) {
			v.fail(CodeBadValue, append(slices.Clone(at), "timeout"), "timeout must be between 1s and 1h")
		}
		if st.Memory != nil && st.Memory.Bytes() <= 0 {
			v.fail(CodeBadValue, append(slices.Clone(at), "memory"), "memory must be positive")
		}
		if st.CPUs != nil && *st.CPUs <= 0 {
			v.fail(CodeBadValue, append(slices.Clone(at), "cpus"), "cpus must be positive")
		}
		for j, sec := range st.Secrets {
			if !sc.secrets[sec] {
				v.fail(CodeReference, append(slices.Clone(at), "secrets", j), "secret %q is not declared: add it to the project's `secrets:`", sec)
			}
		}
		v.retry(st.Retry, append(slices.Clone(at), "retry"))
	}
}

func (v *val) retry(r *Retry, keys []any) {
	if r == nil {
		return
	}
	if r.Attempts < 1 || r.Attempts > MaxRetries {
		v.fail(CodeBadValue, append(slices.Clone(keys), "attempts"), "attempts must be between 1 and %d", MaxRetries)
	}
	if r.Backoff != nil && r.Backoff.Std() < 0 {
		v.fail(CodeBadValue, append(slices.Clone(keys), "backoff"), "backoff must not be negative")
	}
}

// action checks exactly one action. ownImage says a run without an image runs in the image of the service itself: it
// holds for the steps of a container that come after its build (before_activate, after_activate).
func (v *val) action(a *Action, sc *scope, keys []any, ownImage bool) {
	n := 0
	if a.Run != nil {
		n++
	}
	if len(a.Host) > 0 {
		n++
	}
	if a.HTTP != nil {
		n++
	}
	if a.Backup != "" {
		n++
	}
	switch {
	case n == 0:
		v.fail(CodeRequired, keys, "needs one action: run, host, http or backup")
		return
	case n > 1:
		v.fail(CodeConflict, keys, "takes one action: run, host, http or backup")
		return
	}
	switch {
	case a.Run != nil:
		r := a.Run
		switch {
		case r.Image.IsZero() && r.Use == "" && !ownImage:
			v.fail(CodeRequired, append(slices.Clone(keys), "run"), "a run needs an `image` or a `use` (the image an earlier step built)")
		case !r.Image.IsZero() && r.Use != "":
			v.fail(CodeConflict, append(slices.Clone(keys), "run"), "a run takes an image or a use, not both")
		}
		if r.Image.Name != "" && !imagePattern.MatchString(r.Image.Name) {
			v.fail(CodeBadValue, append(slices.Clone(keys), "run", "image"), "image %q is not a valid image name", r.Image.Name)
		}
		if r.Dir != "" && (strings.HasPrefix(r.Dir, "/") || slices.Contains(strings.Split(path.Clean(r.Dir), "/"), "..")) {
			v.fail(CodeBadValue, append(slices.Clone(keys), "run", "dir"), "dir must stay inside the workspace")
		}
		for name := range r.Env {
			if !envNamePattern.MatchString(name) {
				v.fail(CodeBadValue, append(slices.Clone(keys), "run", "env", name), "%q is not a variable name", name)
			}
		}
	case a.HTTP != nil:
		v.httpAction(a.HTTP, sc, append(slices.Clone(keys), "http"))
	case a.Backup != "":
		s, ok := sc.services[a.Backup]
		switch {
		case !ok:
			v.fail(CodeReference, append(slices.Clone(keys), "backup"), "%q is not a service of this project", a.Backup)
		case s.Kind != "database":
			v.fail(CodeReference, append(slices.Clone(keys), "backup"), "%q is a %s service: a backup names a database", a.Backup, s.Kind)
		}
	}
}

func (v *val) httpAction(h *HTTPAction, sc *scope, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	if !validURL(h.URL) {
		v.fail(CodeBadValue, at("url"), "url must be an http(s) URL")
	}
	if h.Method != "" && !slices.Contains([]string{"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"}, strings.ToUpper(h.Method)) {
		v.fail(CodeBadValue, at("method"), "method must be GET, POST, PUT, PATCH, DELETE or HEAD")
	}
	if b := h.Bearer; b != nil {
		switch {
		case b.Secret != "" && (b.From != "" || b.Env != ""):
			v.fail(CodeConflict, at("bearer"), "bearer is a secret, or a variable of a service (from and env), not both")
		case b.Secret != "":
			if !sc.secrets[b.Secret] {
				v.fail(CodeReference, at("bearer", "secret"), "secret %q is not declared: add it to the project's `secrets:`", b.Secret)
			}
		case b.From == "" || b.Env == "":
			v.fail(CodeRequired, at("bearer"), "bearer needs a `secret`, or `from` (a service) and `env` (one of its variables)")
		default:
			if _, ok := sc.services[b.From]; !ok {
				v.fail(CodeReference, at("bearer", "from"), "%q is not a service of this project", b.From)
			}
		}
	}
	for i, code := range h.ExpectStatus {
		if code < 100 || code > 599 {
			v.fail(CodeBadValue, at("expect_status", i), "status must be an HTTP status code")
		}
	}
}

// ---- static, files, job, database -----------------------------------------------------------------------------------

func (v *val) static(s *Static, sc *scope, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	if len(s.From) == 0 {
		v.fail(CodeRequired, at("from"), "a static service needs `from`: the globs of the files to serve, relative to the build")
	}
	for i, g := range s.From {
		v.glob(g, at("from", i))
	}
	if s.Keep != nil && *s.Keep < 1 {
		v.fail(CodeBadValue, at("keep"), "keep must be at least 1")
	}
	if sv := s.Serve; sv != nil {
		for _, p := range []struct{ name, val string }{{"index", sv.Index}, {"not_found", sv.NotFound}} {
			if p.val != "" && (strings.HasPrefix(p.val, "/") || strings.Contains(p.val, "..")) {
				v.fail(CodeBadValue, at("serve", p.name), "%s is a file of the site, relative to its root", p.name)
			}
		}
		if len(sv.TryFiles) > 0 && sv.NotFound != "" {
			v.warn(CodeConflict, at("serve"), "try_files answers every unknown path: not_found is never reached unless the last entry is a status")
		}
	}
	v.recipe(&s.Recipe, "static", sc, keys)
	v.watch(&s.Common, sc, len(s.BeforeBuild) > 0, keys)
	for i, t := range s.Publish {
		if t.Target == "local" {
			v.warn(CodeConflict, at("publish", i), "a static service is already published locally: this entry has no effect")
		}
	}
}

func (v *val) files(f *Files, sc *scope, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	if len(f.Publish) == 0 {
		v.fail(CodeRequired, at("publish"), "a files service needs `publish`: where the files go")
	}
	if f.Keep != nil && *f.Keep < 1 {
		v.fail(CodeBadValue, at("keep"), "keep must be at least 1")
	}
	v.steps(f.Steps, sc, at("steps"), false)
	v.recipe(&f.Recipe, "files", sc, keys)
	v.watch(&f.Common, sc, len(f.Steps) > 0 || len(f.BeforeBuild) > 0, keys)
	for i, t := range f.Publish {
		if t.Target == "local" && len(t.From) == 0 {
			v.fail(CodeRequired, at("publish", i, "from"), "a local publication needs `from`: the globs of the files to publish")
		}
	}
}

func (v *val) job(j *Job, sc *scope, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	if j.Build != nil {
		v.builtJob(j, at)
	}
	does := j.Does()
	v.action(&does, sc, keys, j.Build != nil)
	if j.Schedule != "" {
		if j.Timezone != "" {
			if _, err := time.LoadLocation(j.Timezone); err != nil {
				v.fail(CodeBadValue, at("timezone"), "unknown timezone %q", j.Timezone)
			}
		}
		if _, err := schedule.Parse(j.Schedule, jobLocation(j.Timezone)); err != nil {
			v.fail(CodeBadValue, at("schedule"), "schedule: %v", err)
		}
	} else if j.CatchUp || j.Paused || j.AlertAfter != nil || j.RealertAfter != nil {
		v.warn(CodeBadValue, keys, "a job without `schedule` runs on demand only: catch_up, paused, alert_after and realert_after have no effect")
	}
	if j.Timeout != nil && (j.Timeout.Std() <= 0 || j.Timeout.Std() > MaxJobTimeout) {
		v.fail(CodeBadValue, at("timeout"), "timeout must be between 1s and 1h")
	}
	if j.AlertAfter != nil && *j.AlertAfter < 1 {
		v.fail(CodeBadValue, at("alert_after"), "alert_after must be at least 1")
	}
	if j.RealertAfter != nil && j.RealertAfter.Std() < 0 {
		v.fail(CodeBadValue, at("realert_after"), "realert_after must not be negative")
	}
	v.retry(j.Retry, at("retry"))
	if j.On != nil && j.Build == nil {
		v.fail(CodeBadValue, at("on"), "a job runs on its schedule or on demand: only one with a `build` has triggers, which build its next version")
	}
}

// builtJob checks what a job built from the source says of its image.
func (v *val) builtJob(j *Job, at func(...any) []any) {
	v.build(j.Build, at("build"))
	switch j.Build.Preset {
	case "nextjs", "vite", "static":
		v.fail(CodeConflict, at("build", "preset"), "the preset %s makes a website: a job runs a program (node, python, go, php) or a Dockerfile", j.Build.Preset)
	}
	if len(j.Build.Keep) > 0 {
		v.fail(CodeConflict, at("build", "keep"), "a job has no volume to keep files in: send them somewhere at the end of the run, or use a database")
	}
	if j.Build.On != "" {
		v.fail(CodeConflict, at("build", "on"), "a job is built on the server that runs it")
	}
	if r := j.Run; r != nil {
		if !r.Image.IsZero() || r.Use != "" {
			v.fail(CodeConflict, at("run"), "a job with a `build` runs in the image it builds: remove the image from `run`")
		}
		if r.Dir != "" {
			v.fail(CodeConflict, at("run", "dir"), "a job with a `build` runs where its image says: start the command with a cd instead")
		}
	}
}

func (v *val) database(d *Database, sc *scope, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	if d.Engine == "" {
		v.fail(CodeRequired, at("engine"), "a database needs an engine (%s)", strings.Join(implementedNames(FamEngine), ", "))
		return
	}
	if !v.capability(FamEngine, d.Engine, at("engine")) {
		return
	}
	switch d.Engine {
	case "postgres":
		switch {
		case d.Managed && d.Host != "":
			v.fail(CodeConflict, at("managed"), "a database is managed on the platform or lives on a host, not both")
		case !d.Managed && d.Host == "":
			v.fail(CodeRequired, keys, "a postgres database is `managed: true` or names its `host`")
		case !d.Managed && (d.Database == "" || d.User == ""):
			v.fail(CodeRequired, keys, "an external database needs `database` and `user` (its password is a secret of a postgres connection)")
		}
		if d.Port < 0 || d.Port > 65535 {
			v.fail(CodeBadValue, at("port"), "port must be between 1 and 65535")
		}
		if d.Volume != "" || d.Path != "" {
			v.fail(CodeConflict, keys, "volume and path are for a file-based engine such as sqlite")
		}
	case "mysql":
		if !d.Managed {
			v.fail(CodeRequired, at("managed"), "a mysql database is `managed: true`: one on another server is not supported yet")
		}
		if d.Host != "" || d.Port != 0 || d.Database != "" || d.User != "" || d.Version != 0 || d.Volume != "" || d.Path != "" {
			v.fail(CodeConflict, keys, "a managed mysql database has no other key than `backups`: the platform names it and says where it is")
		}
	case "sqlite":
		v.sqlitePath(d, sc, keys)
		if d.Managed || d.Host != "" || d.Port != 0 {
			v.fail(CodeConflict, keys, "a sqlite database is a file: managed, host and port do not apply")
		}
	case "volume":
		switch {
		case d.Volume == "":
			v.fail(CodeRequired, keys, "a volume database needs `volume`: a volume declared in `resources.volumes`")
		case !sc.volumes[d.Volume]:
			v.fail(CodeReference, at("volume"), "volume %q is not declared: add it to `resources.volumes`", d.Volume)
		}
		if d.Managed || d.Host != "" || d.Port != 0 || d.Path != "" {
			v.fail(CodeConflict, keys, "a volume database is the files of the volume: managed, host, port and path do not apply")
		}
	}
	if d.Shared && !d.Managed {
		v.fail(CodeConflict, at("shared"), "shared applies to a managed database")
	}
	if b := d.Backups; b != nil {
		v.backups(b, at("backups"))
	}
}

// sqlitePath checks where a sqlite database's file is: `path` inside the declared `volume`, relative, or `path` alone, the
// absolute path of the file on the server. The directory holding the file is mounted in the throwaway container of a
// backup, so the path names a file (not a directory) and never climbs out with "..".
func (v *val) sqlitePath(d *Database, sc *scope, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	switch {
	case d.Path == "":
		v.fail(CodeRequired, keys, "a sqlite database needs `path`: the file in `volume` (a declared volume), or alone the absolute path of the file on the server")
		return
	case d.Volume != "":
		if !sc.volumes[d.Volume] {
			v.fail(CodeReference, at("volume"), "volume %q is not declared: add it to `resources.volumes`", d.Volume)
		}
		if path.IsAbs(d.Path) {
			v.fail(CodeBadValue, at("path"), "with `volume`, path is the file inside the volume, relative (app.db, data/app.db); an absolute path names a file on the server and takes no volume")
			return
		}
	case !path.IsAbs(d.Path):
		v.fail(CodeBadValue, at("path"), "path %q is relative: without `volume` it is the absolute path of the file on the server (or name the volume it is in)", d.Path)
		return
	}
	switch base := path.Base(d.Path); {
	case slices.Contains(strings.Split(d.Path, "/"), ".."):
		v.fail(CodeBadValue, at("path"), "path must not contain '..'")
	case strings.ContainsAny(d.Path, ":,\x00\n"):
		v.fail(CodeBadValue, at("path"), "path must not contain ':', ',' or a control character")
	case strings.HasSuffix(d.Path, "/") || base == "." || base == "/":
		v.fail(CodeBadValue, at("path"), "path %q names a directory: it is the database file", d.Path)
	case d.Volume == "" && path.Dir(path.Clean(d.Path)) == "/":
		v.fail(CodeBadValue, at("path"), "the file must be in a directory, not at the root of the server: the directory is mounted in the backup's container")
	}
}

// backupPlan checks what the backups of a database and those of the server share: when they run and how many stay.
func (v *val) backupPlan(cron, timezone string, keep *int, keys []any) {
	at := func(key string) []any { return append(slices.Clone(keys), key) }
	if cron == "" {
		v.fail(CodeRequired, at("schedule"), "backups need a `schedule`")
	} else if _, err := schedule.Parse(cron, jobLocation(timezone)); err != nil {
		v.fail(CodeBadValue, at("schedule"), "schedule: %v", err)
	}
	if timezone != "" {
		if _, err := time.LoadLocation(timezone); err != nil {
			v.fail(CodeBadValue, at("timezone"), "unknown timezone %q", timezone)
		}
	}
	if keep != nil && *keep < 1 {
		v.fail(CodeBadValue, at("keep"), "keep must be at least 1")
	}
}

// serverBackups checks the backups of the server itself. What they protect from is the loss of the machine, so a copy that
// stays on it is worth a warning.
func (v *val) serverBackups(b *BackupDefaults) {
	keys := k("platform", "backups", "server")
	v.backupPlan(b.Server.Schedule, b.Server.Timezone, b.Server.Keep, keys)
	if len(b.Recipients) == 0 {
		v.fail(CodeRequired, k("platform", "backups", "recipients"), "the backups of the server hold its secrets and are only kept encrypted: add an age public key to `recipients`")
	}
	if !slices.ContainsFunc(b.Destinations, func(d Destination) bool { return d.Connection != "" }) {
		v.warn(CodeRequired, keys, "the backups of the server stay on this machine, and are lost with it: add an s3 connection to platform.backups.destinations")
	}
}

func (v *val) backups(b *Backups, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	v.backupPlan(b.Schedule, b.Timezone, b.Keep, keys)
	if b.KeepDays < 0 {
		v.fail(CodeBadValue, at("keep_days"), "keep_days must not be negative")
	}
	if b.KeepPreDeploy != nil && *b.KeepPreDeploy < 0 {
		v.fail(CodeBadValue, at("keep_pre_deploy"), "keep_pre_deploy must not be negative")
	}
	v.recipients(b.Recipients, at("recipients"), v.warn, ": every backup would fail")
	v.destinations(b.Destinations, at("destinations"))
}

// recipients reports the keys no backup could be encrypted to.
func (v *val) recipients(list []string, keys []any, report func(code string, keys []any, format string, args ...any), so string) {
	quantum := 0
	for i, r := range list {
		if _, err := AgeRecipient(r); err != nil {
			report(CodeBadValue, append(slices.Clone(keys), i), "%v%s", err, so)
		} else if strings.HasPrefix(r, postQuantum) {
			quantum++
		}
	}
	if quantum > 0 && quantum < len(list) {
		report(CodeConflict, keys, "a backup cannot be encrypted both to a post-quantum key (age1pq1…) and to another one%s", so)
	}
}

const postQuantum = "age1pq1"

// AgeRecipient reads an age public key: a post-quantum one, which age-keygen makes since age 1.4, or one of before.
func AgeRecipient(r string) (age.Recipient, error) {
	var out age.Recipient
	var err error
	if strings.HasPrefix(r, postQuantum) {
		out, err = age.ParseHybridRecipient(r)
	} else {
		out, err = age.ParseX25519Recipient(r)
	}
	if err != nil {
		return nil, fmt.Errorf("%q is not an age public key (age1…, as printed by `age-keygen`)", short(r))
	}
	return out, nil
}

// short cuts a key that is too long to be said: a post-quantum one has 2000 characters.
func short(r string) string {
	if len(r) > 80 {
		return r[:77] + "..."
	}
	return r
}

func (v *val) destinations(list []Destination, keys []any) {
	for i, d := range list {
		dk := append(slices.Clone(keys), i)
		switch {
		case d.Local != "" && d.Connection != "":
			v.fail(CodeConflict, dk, "a destination is a local directory or a connection, not both")
		case d.Local == "" && d.Connection == "":
			v.fail(CodeRequired, dk, "a destination needs `local` or `connection`")
		case d.Local != "" && !strings.HasPrefix(d.Local, "/"):
			v.fail(CodeBadValue, append(slices.Clone(dk), "local"), "local must be an absolute path on the server")
		case d.Connection != "":
			typ, _, err := SplitConnection(d.Connection)
			ct, ok := ConnectionTypeByName(typ)
			if err != nil || !ok || !slices.Contains(ct.Slots, "backup_destination") {
				v.fail(CodeBadValue, append(slices.Clone(dk), "connection"), "%q cannot receive backups: use an s3 connection", d.Connection)
			}
		}
	}
}

func jobLocation(tz string) *time.Location {
	if tz == "" {
		return time.UTC
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return time.UTC
	}
	return loc
}
