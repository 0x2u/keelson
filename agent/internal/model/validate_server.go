package model

import (
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

var knownPrivileges = []string{AllowHostSteps, AllowDockerPrivilege, AllowDockerSocket, AllowDockerHostNS}

// validate checks a server file by itself.
func (s *Server) validate() Issues {
	root := s.Name
	if root == "" {
		root = "server"
	}
	v := &val{root: root, node: s.node}
	if s.Doc != "" && s.Doc != DocServer {
		v.fail(CodeSchema, k("kind"), "kind is %q, this document is a server", s.Doc)
	}
	if s.Name != "" && !ValidName(s.Name) {
		v.fail(CodeBadValue, k("server"), "server name %q must be lowercase letters, digits, '-' or '_'", s.Name)
	}
	if p := s.Platform; p != nil {
		v.platform(p)
	}
	conns := map[string]*ConnectionDef{}
	names := make([]string, 0, len(s.Connections))
	for n := range s.Connections {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		if c := s.Connections[n]; c != nil {
			v.connection(n, c)
			conns[n] = c
		}
	}
	for i, r := range s.Registries {
		c, ok := conns[r]
		switch {
		case !ok:
			v.fail(CodeReference, k("registries", i), "connection %q is not defined in this file", r)
		case c.Type != "registry":
			v.fail(CodeBadValue, k("registries", i), "%q is a %s connection, not a registry", r, c.Type)
		}
	}
	if b := s.BackupPlan(); b.Server != nil {
		for i, d := range b.Destinations {
			if d.Connection != "" && conns[d.Connection] == nil {
				v.fail(CodeReference, k("platform", "backups", "destinations", i, "connection"), "connection %q is not defined in this file", d.Connection)
			}
		}
	}
	if n := s.Notifications; n != nil {
		for i, ch := range n.Channels {
			c, ok := conns[ch]
			switch {
			case !ok:
				v.fail(CodeReference, k("notifications", "channels", i), "connection %q is not defined in this file", ch)
			default:
				if ct, known := ConnectionTypeByName(c.Type); known && !slices.Contains(ct.Slots, "notifications") {
					v.fail(CodeBadValue, k("notifications", "channels", i), "a %s connection cannot be a notification channel", c.Type)
				}
			}
		}
		for i, e := range n.Events {
			if !slices.Contains(knownEvents, e) {
				v.fail(CodeUnknown, k("notifications", "events", i), "unknown event %q (known: %s)", e, strings.Join(knownEvents, ", "))
			}
		}
		if t := n.Thresholds; t != nil {
			for _, p := range []struct {
				name string
				val  *int
				max  int
			}{{"disk_percent", t.DiskPercent, 100}, {"memory_percent", t.MemoryPercent, 100}, {"cert_warn_days", t.CertWarnDays, 365},
				{"traffic_error_percent", t.TrafficErrorPercent, 100}, {"traffic_min_requests", t.TrafficMinRequests, 1_000_000}} {
				if p.val != nil && (*p.val < 1 || *p.val > p.max) {
					v.fail(CodeBadValue, k("notifications", "thresholds", p.name), "%s must be between 1 and %d", p.name, p.max)
				}
			}
		}
		if n.Cooldown != nil && n.Cooldown.Std() < 0 {
			v.fail(CodeBadValue, k("notifications", "cooldown"), "cooldown must not be negative")
		}
		if n.DashboardURL != "" && !validBaseURL(n.DashboardURL) {
			v.fail(CodeBadValue, k("notifications", "dashboard_url"), "%q is not the address of a dashboard, such as https://keelson.example.com", n.DashboardURL)
		}
		if len(n.Channels) == 0 {
			v.warn(CodeRequired, k("notifications"), "no channel: events are only logged")
		}
	}
	seen := map[string]bool{}
	for i, o := range s.Observed {
		switch {
		case o.Container == "":
			v.fail(CodeRequired, k("observed", i), "an observed entry names a container")
		case seen[o.Container]:
			v.fail(CodeDuplicate, k("observed", i), "container %q is listed twice", o.Container)
		}
		seen[o.Container] = true
	}
	return v.out
}

func (v *val) platform(p *Platform) {
	if p.Runtime != "" {
		v.capability(FamRuntime, p.Runtime, k("platform", "runtime"))
	}
	for i, a := range p.Allow {
		if !slices.Contains(knownPrivileges, a) {
			v.fail(CodeUnknown, k("platform", "allow", i), "unknown privilege %q (known: %s)", a, strings.Join(knownPrivileges, ", "))
		}
	}
	for name, val := range p.Labels {
		if !ValidName(name) || val == "" {
			v.fail(CodeBadValue, k("platform", "labels", name), "a label is a lowercase name with a value")
		}
	}
	if px := p.Proxy; px != nil {
		if px.Type != "" && px.Type != "caddy" {
			v.fail(CodeBadValue, k("platform", "proxy", "type"), "only caddy is supported")
		}
		if px.Admin != "" && !validURL(px.Admin) {
			v.fail(CodeBadValue, k("platform", "proxy", "admin"), "admin must be the http(s) URL of Caddy's admin API")
		}
		if px.TLS != "" && px.TLS != "internal" {
			v.fail(CodeBadValue, k("platform", "proxy", "tls"), "tls is empty (public certificates) or \"internal\"")
		}
		if px.AccessLog != "" && !strings.HasPrefix(px.AccessLog, "/") {
			v.fail(CodeBadValue, k("platform", "proxy", "access_log"), "access_log must be an absolute path")
		}
		for i, c := range px.TrustedProxies {
			if !validCIDR(c) {
				v.fail(CodeBadValue, k("platform", "proxy", "trusted_proxies", i), "%q is not an IP address or a CIDR range", c)
			}
		}
		names := map[string]bool{}
		for i, c := range px.Certificates {
			at := k("platform", "proxy", "certificates", i)
			switch {
			case !ValidName(c.Name):
				v.fail(CodeBadValue, at, "a certificate needs a name of lowercase letters, digits, '-' or '_'")
			case names[c.Name]:
				v.fail(CodeDuplicate, at, "certificate %q is defined twice", c.Name)
			}
			names[c.Name] = true
			if !strings.HasPrefix(c.CertFile, "/") || !strings.HasPrefix(c.KeyFile, "/") {
				v.fail(CodeBadValue, at, "cert_file and key_file must be absolute paths")
			}
		}
	}
	if b := p.Builds; b != nil {
		if b.Parallel != nil && *b.Parallel < 1 {
			v.fail(CodeBadValue, k("platform", "builds", "parallel"), "parallel must be at least 1")
		}
		if b.Queue != nil && *b.Queue < 0 {
			v.fail(CodeBadValue, k("platform", "builds", "queue"), "queue must not be negative")
		}
	}
	if b := p.BuildLimits; b != nil {
		if b.CPUs != nil && *b.CPUs <= 0 {
			v.fail(CodeBadValue, k("platform", "build_limits", "cpus"), "cpus must be positive")
		}
		if b.Timeout != nil && (b.Timeout.Std() <= 0 || b.Timeout.Std() > MaxStepTimeout) {
			v.fail(CodeBadValue, k("platform", "build_limits", "timeout"), "timeout must be between 1s and 1h")
		}
		if b.KeepImages != nil && (*b.KeepImages < 1 || *b.KeepImages > 100) {
			v.fail(CodeBadValue, k("platform", "build_limits", "keep_images"), "keep_images must be between 1 and 100")
		}
	}
	if r := p.Retention; r != nil {
		if r.Deployments != nil && *r.Deployments < 1 {
			v.fail(CodeBadValue, k("platform", "retention", "deployments"), "deployments must be at least 1")
		}
		for _, d := range []struct {
			name string
			val  *Duration
		}{{"logs", r.Logs}, {"artifacts", r.Artifacts}, {"stats", r.Stats}} {
			if d.val != nil && d.val.Std() < time.Hour {
				v.fail(CodeBadValue, k("platform", "retention", d.name), "%s must be at least 1h: nothing is kept forever, but nothing is dropped at once either", d.name)
			}
		}
		if r.BuildCache != nil && *r.BuildCache <= 0 {
			v.fail(CodeBadValue, k("platform", "retention", "build_cache"), "build_cache must be larger than 0: leave it out to keep all of it")
		}
	}
	if sc := p.ImageScan; sc != nil && sc.Every != nil && sc.Every.Std() < time.Hour {
		v.fail(CodeBadValue, k("platform", "image_scan", "every"), "every must be at least 1h")
	}
	if up := p.ImageUpdates; up != nil && up.Every != nil && up.Every.Std() < time.Hour {
		v.fail(CodeBadValue, k("platform", "image_updates", "every"), "every must be at least 1h")
	}
	if b := p.Backups; b != nil {
		for i, r := range b.Recipients {
			if err := recipientError(r); err != nil {
				v.fail(CodeBadValue, k("platform", "backups", "recipients", i), "%v", err)
			}
		}
		v.destinations(b.Destinations, k("platform", "backups", "destinations"))
		if b.Server != nil {
			v.serverBackups(b)
		}
	}
	if pg := p.Postgres; pg != nil {
		if pg.Version != nil && (*pg.Version < 12 || *pg.Version > 99) {
			v.fail(CodeBadValue, k("platform", "postgres", "version"), "version must be a PostgreSQL major version")
		}
		if pg.Port != nil && (*pg.Port < 1 || *pg.Port > 65535) {
			v.fail(CodeBadValue, k("platform", "postgres", "port"), "port must be between 1 and 65535")
		}
	}
	if my := p.MySQL; my != nil {
		if my.Port != nil && (*my.Port < 1 || *my.Port > 65535) {
			v.fail(CodeBadValue, k("platform", "mysql", "port"), "port must be between 1 and 65535")
		}
		if my.Memory != nil && my.Memory.Bytes() < minMySQLMemory {
			v.fail(CodeBadValue, k("platform", "mysql", "memory"), "MySQL needs at least 384M of memory")
		}
	}
}

// minMySQLMemory is what MySQL starts and serves with.
const minMySQLMemory = 384 << 20

// connection checks the non-secret half of a connection against its type.
func (v *val) connection(ref string, c *ConnectionDef) {
	at := func(more ...any) []any { return append([]any{"connections", ref}, more...) }
	typ, _, err := SplitConnection(ref)
	if err != nil {
		v.fail(CodeBadValue, at(), "%v", err)
		return
	}
	if c.Type == "" {
		v.fail(CodeRequired, at("type"), "a connection needs a `type`")
		return
	}
	if c.Type != typ {
		v.fail(CodeConflict, at("type"), "the connection is named %s but its type is %s", ref, c.Type)
		return
	}
	ct, ok := ConnectionTypeByName(c.Type)
	if !ok {
		v.fail(CodeUnknown, at("type"), "unknown connection type %q (known: %s)", c.Type, connectionTypeNames())
		return
	}
	if ct.Scope != ScopeAgent {
		v.fail(CodeBadValue, at("type"), "a %s connection is used by the dashboard and is never sent to a server: it does not belong in server.yaml", ct.Name)
		return
	}
	if ct.Free {
		for i, name := range c.Keys {
			if !envNamePattern.MatchString(name) {
				v.fail(CodeBadValue, at("keys", i), "%q is not a variable name", name)
			}
		}
		for name := range c.Values {
			if !envNamePattern.MatchString(name) {
				v.fail(CodeBadValue, at("values", name), "%q is not a variable name", name)
			}
			if slices.Contains(c.Keys, name) {
				v.fail(CodeConflict, at("values", name), "%s is both a secret key and a value", name)
			}
		}
		if len(c.Fields) > 0 {
			for name := range c.Fields {
				v.fail(CodeUnknownKey, at(name), "unknown key %q: a %s connection has `keys` (secret names) and `values`", name, ct.Name)
			}
		}
		if ct.Name == "token" && (len(c.Keys) > 0 || len(c.Values) > 0) {
			v.fail(CodeBadValue, at(), "a token connection holds one secret value, set through the API: it has no keys or values in the file")
		}
		return
	}
	if len(c.Keys) > 0 || len(c.Values) > 0 {
		v.fail(CodeUnknownKey, at(), "`keys` and `values` belong to the free connection types")
	}
	var fields []string
	for name := range c.Fields {
		fields = append(fields, name)
	}
	sort.Strings(fields)
	for _, name := range fields {
		f, known := ct.Field(name)
		switch {
		case !known:
			v.fail(CodeUnknownKey, at(name), "unknown field %q of a %s connection (fields: %s)", name, ct.Name, fieldNames(ct))
		case f.Secret:
			v.fail(CodeBadValue, at(name), "%s is a secret: it is set through the API, write-only, and never written in a file", name)
		default:
			v.fieldValue(f, c.Fields[name], at(name))
		}
	}
	for _, f := range ct.Fields {
		if f.Required && !f.Secret {
			if _, set := c.Fields[f.Name]; !set {
				v.fail(CodeRequired, at(f.Name), "a %s connection needs `%s`", ct.Name, f.Name)
			}
		}
	}
}

func (v *val) fieldValue(f ConnField, val string, keys []any) {
	switch f.Kind {
	case FieldURL:
		if !validURL(val) {
			v.fail(CodeBadValue, keys, "%s must be an http(s) URL", f.Name)
		}
	case FieldInt:
		if n, err := strconv.Atoi(val); err != nil || n < 0 {
			v.fail(CodeBadValue, keys, "%s must be a whole number", f.Name)
		}
	case FieldDuration:
		if d, err := ParseDuration(val); err != nil || d <= 0 {
			v.fail(CodeBadValue, keys, "%s must be a duration such as 5m", f.Name)
		}
	case FieldBool:
		if val != "true" && val != "false" {
			v.fail(CodeBadValue, keys, "%s must be true or false", f.Name)
		}
	}
	if val == "" {
		v.fail(CodeBadValue, keys, "%s must not be empty", f.Name)
	}
}

// ---- across documents -------------------------------------------------------------------------------------------------

// Check validates a configuration against what its server provides, and what its projects share: the privileges a
// project's steps and containers ask for, the certificates its routes name, the hosts two projects would both answer on.
// A project whose connection is missing on this server is not an error of the file: the affected service is reported as
// blocked (a warning with CodeBlocked), and nothing else is affected.
func (c *Config) Check() Issues {
	var out Issues
	srv := c.Server
	if srv == nil {
		return Issues{{Severity: SeverityError, Path: "server", Code: CodeRequired, Message: "no server file"}}
	}
	allow := map[string]bool{}
	certs := map[string]bool{}
	if srv.Platform != nil {
		for _, a := range srv.Platform.Allow {
			allow[a] = true
		}
		if srv.Platform.Proxy != nil {
			for _, cert := range srv.Platform.Proxy.Certificates {
				certs[cert.Name] = true
			}
		}
	}
	type owner struct{ project, env string }
	hosts := map[string]owner{}

	for _, p := range c.Projects {
		for _, envName := range p.EnvNames() {
			env, _ := p.Effective(envName)
			if env == nil || !c.appliesHere(env) {
				continue
			}
			add := func(sev, code, svc, format string, args ...any) {
				path := p.Name
				if svc != "" {
					path += "/" + svc
				}
				path += "@" + envName
				out = append(out, Issue{Severity: sev, Path: path, Code: code, Message: fmt.Sprintf(format, args...)})
			}
			names := make([]string, 0, len(env.Services))
			for n := range env.Services {
				names = append(names, n)
			}
			sort.Strings(names)
			for _, n := range names {
				s := env.Services[n]
				if !c.onThisServer(serverOf(env, s), srv) {
					continue
				}
				c.checkService(p, env, s, srv, allow, add)
			}
			for _, r := range env.Routes {
				if r.TLS != nil && !certs[r.TLS.Certificate] {
					add(SeverityError, CodeReference, "", "route %s names certificate %q, which this server does not define in platform.proxy.certificates", strings.Join(r.AllHosts(), ","), r.TLS.Certificate)
				}
				if env.Generated {
					continue
				}
				for _, h := range r.AllHosts() {
					if o, dup := hosts[h]; dup {
						add(SeverityError, CodeDuplicate, "", "host %s is already routed by %s@%s", h, o.project, o.env)
						continue
					}
					hosts[h] = owner{p.Name, envName}
				}
			}
			for _, ch := range channelsOf(p) {
				if _, ok := srv.Connections[ch]; !ok {
					add(SeverityWarning, CodeBlocked, "", "notification channel %s is not defined on this server: the project's alerts fall back to the server's", ch)
				}
			}
		}
	}
	return append(out, c.baseConflicts()...)
}

// baseConflicts refuses two references that would be named alike: the name of a container, a volume or a directory is
// Ref.Base, and a project "a-b" with a service "c" gives the same one as a project "a" with a service "b-c". Only what
// runs on this server can collide.
func (c *Config) baseConflicts() Issues {
	var out Issues
	seen := map[string]Ref{}
	for _, in := range c.Instances() {
		base := in.Ref.Base()
		first, dup := seen[base]
		if !dup {
			seen[base] = in.Ref
			continue
		}
		out = append(out, Issue{Severity: SeverityError, Path: in.Ref.String(), Code: CodeConflict, Line: in.Service.Line,
			Message: fmt.Sprintf("%s and %s would both be named %q: containers, volumes and directories are named after project, service and environment joined by '-', so rename one of them", first, in.Ref, base)})
	}
	return out
}

func channelsOf(p *Project) []string {
	if p.Notifications == nil {
		return nil
	}
	return p.Notifications.Channels
}

func (c *Config) checkService(p *Project, env *Env, s *Service, srv *Server, allow map[string]bool, add func(sev, code, svc, format string, args ...any)) {
	blocked := func(ref string) {
		if _, ok := srv.Connections[ref]; !ok {
			add(SeverityWarning, CodeBlocked, s.Name, "blocked: connection %s is not defined on this server", ref)
		}
	}
	for _, u := range append(slices.Clone(env.Uses), s.Common().Uses...) {
		if u.Connection != "" {
			blocked(u.Connection)
		}
	}
	hostStep := func(list []Step, where string) {
		for _, st := range list {
			if len(st.Host) > 0 && !allow[AllowHostSteps] {
				add(SeverityError, CodePrivilege, s.Name, "step %q runs a command on the host: the server must grant it with platform.allow: [host_steps]", st.Name)
			}
		}
	}
	switch sp := s.Spec.(type) {
	case *Container:
		hostStep(sp.BeforeBuild, "before_build")
		hostStep(sp.BeforeActivate, "before_activate")
		hostStep(sp.AfterActivate, "after_activate")
		if d := sp.Docker; d != nil {
			if d.Privileged && !allow[AllowDockerPrivilege] {
				add(SeverityError, CodePrivilege, s.Name, "docker.privileged needs platform.allow: [docker_privileged]")
			}
			if (d.PID == "host" || d.IPC == "host") && !allow[AllowDockerHostNS] {
				add(SeverityError, CodePrivilege, s.Name, "docker pid/ipc host needs platform.allow: [docker_host_namespaces]")
			}
		}
		if sp.Run != nil {
			for _, vol := range sp.Run.Volumes {
				src, _, _ := strings.Cut(vol, ":")
				if src == "/" || strings.HasSuffix(src, "docker.sock") {
					if src == "/" || !allow[AllowDockerSocket] {
						add(SeverityError, CodePrivilege, s.Name, "volume %s needs platform.allow: [docker_socket] (and a bind on / is never allowed)", vol)
					}
				}
			}
		}
	case *Static:
		hostStep(sp.BeforeBuild, "before_build")
	case *Files:
		hostStep(sp.Steps, "steps")
		hostStep(sp.BeforeBuild, "before_build")
	case *Job:
		if len(sp.Host) > 0 && !allow[AllowHostSteps] {
			add(SeverityError, CodePrivilege, s.Name, "this job runs a command on the host: the server must grant it with platform.allow: [host_steps]")
		}
	case *Database:
		if b := c.withBackupDefaults(s).Spec.(*Database).Backups; b != nil {
			if len(b.Recipients) == 0 {
				add(SeverityWarning, CodeRequired, s.Name, "%s", NoBackupKey)
			}
			if len(b.Destinations) == 0 {
				add(SeverityWarning, CodeRequired, s.Name, "backups without a destination are kept in the agent's default directory, on this server")
			}
			for _, d := range b.Destinations {
				if d.Connection != "" {
					blocked(d.Connection)
				}
			}
		}
	}
	if rec := recipeOf(s); rec != nil {
		for _, t := range rec.Publish {
			if t.Connection != "" {
				blocked(t.Connection)
			}
		}
	}
}

func recipeOf(s *Service) *Recipe {
	switch sp := s.Spec.(type) {
	case *Container:
		return &sp.Recipe
	case *Static:
		return &sp.Recipe
	case *Files:
		return &sp.Recipe
	}
	return nil
}
