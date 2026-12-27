package model

import (
	"fmt"
	"net"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// ---- routes ---------------------------------------------------------------------------------------------------------

var redirectCodes = []int{301, 302, 303, 307, 308}

// routeTargets lists every service a route sends traffic to, in the route's order.
func routeTargets(r Route) []string {
	out := slices.Clone([]string(r.To))
	for _, p := range r.Paths {
		out = append(out, p.To...)
	}
	return out
}

// DefaultRedirectCode is what a redirect answers when it names no code.
const DefaultRedirectCode = 308

func (v *val) routes(list []Route, sc *scope, keys []any) {
	hosts := map[string]int{}
	for i, r := range list {
		at := append(slices.Clone(keys), i)
		v.route(r, sc, at)
		for _, h := range r.AllHosts() {
			if first, dup := hosts[h]; dup {
				v.fail(CodeDuplicate, at, "host %s is already routed by routes[%d]", h, first)
				continue
			}
			hosts[h] = i
		}
	}
}

func (v *val) route(r Route, sc *scope, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	if r.Host == "" && len(r.Hosts) == 0 {
		v.fail(CodeRequired, keys, "a route needs a `host` (or `hosts`)")
	}
	for _, h := range r.AllHosts() {
		if !validHost(h) {
			v.fail(CodeBadValue, at("host"), "%q is not a host name: use lowercase letters, digits, '-' and dots; a leading *. makes a wildcard; {pr} stands for a pull request number in a preview", h)
		}
	}
	forms := 0
	if len(r.To) > 0 {
		forms++
	}
	if r.Redirect != nil {
		forms++
	}
	if r.Upstream != "" {
		forms++
	}
	switch {
	case forms == 0:
		v.fail(CodeRequired, keys, "a route needs one of `to`, `redirect` or `upstream`")
		return
	case forms > 1:
		v.fail(CodeConflict, keys, "a route takes one of `to`, `redirect` or `upstream`")
		return
	}
	if len(r.Paths) > 0 && len(r.To) == 0 {
		v.fail(CodeConflict, at("paths"), "paths refine a route that has `to`")
	}
	switch {
	case r.Redirect != nil:
		if r.Redirect.To == "" {
			v.fail(CodeRequired, at("redirect", "to"), "a redirect needs its target")
		}
		if r.Redirect.Code != 0 && !slices.Contains(redirectCodes, r.Redirect.Code) {
			v.fail(CodeBadValue, at("redirect", "code"), "code must be one of 301, 302, 303, 307, 308")
		}
	case r.Upstream != "":
		if !validURL(r.Upstream) {
			v.fail(CodeBadValue, at("upstream"), "upstream must be an http(s) URL")
		}
	default:
		v.target(r.To, sc, at("to"))
		for i, p := range r.Paths {
			pk := at("paths", i)
			if !strings.HasPrefix(p.Path, "/") {
				v.fail(CodeBadValue, append(slices.Clone(pk), "path"), "a path rule starts with /")
			}
			if len(p.To) == 0 {
				v.fail(CodeRequired, append(slices.Clone(pk), "to"), "a path rule needs `to`")
				continue
			}
			v.target(p.To, sc, append(slices.Clone(pk), "to"))
		}
	}
	for name := range r.Headers {
		if strings.TrimSpace(name) == "" || strings.ContainsAny(name, " :\t") {
			v.fail(CodeBadValue, at("headers", name), "%q is not a header name", name)
		}
	}
	if r.TLS != nil && r.TLS.Certificate == "" {
		v.fail(CodeRequired, at("tls", "certificate"), "tls needs the name of a certificate of the server")
	}
	if a := r.Access; a != nil {
		for i, cidr := range a.Allow {
			if !validCIDR(cidr) {
				v.fail(CodeBadValue, at("access", "allow", i), "%q is not an IP address or a CIDR range", cidr)
			}
		}
		if a.BasicAuth != nil {
			v.basicAuth(a.BasicAuth, sc, at("access", "basic_auth"))
		}
	}
	if r.Proxy != nil {
		v.routeProxy(r, sc, at("proxy"))
	}
}

var (
	// A user name has no colon (it ends the name in the header) and nothing the proxy would read as a placeholder.
	basicUserPattern = regexp.MustCompile(`^[A-Za-z0-9._@+-]{1,64}$`)
	// A realm is sent between quotes in a header: printable ASCII without a quote, a backslash or braces.
	realmPattern = regexp.MustCompile(`^[ !#-\[\]-z|~]{0,128}$`)
	// An open prefix is compared with the path exactly as the client sent it, so it holds only what a path carries
	// unencoded. No ';' (path parameters), '*' or '%'.
	exceptPattern = regexp.MustCompile(`^(/[A-Za-z0-9._~!$&'()+,=:@-]+)+$`)
)

func (v *val) basicAuth(b *BasicAuth, sc *scope, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	if !realmPattern.MatchString(b.Realm) {
		v.fail(CodeBadValue, at("realm"), "a realm is at most 128 printable characters, without quotes, backslashes or braces")
	}
	if len(b.Users) == 0 {
		v.fail(CodeRequired, at("users"), "basic_auth needs at least one user: `users: {alice: ALICE_PASSWORD}`")
	}
	for _, user := range sortedKeys(b.Users) {
		secret := b.Users[user]
		if !basicUserPattern.MatchString(user) {
			v.fail(CodeBadValue, at("users", user), "%q is not a user name: letters, digits and . _ @ + - (at most 64)", user)
		}
		switch {
		case !envNamePattern.MatchString(secret):
			// The value is not repeated: somebody may have written the password itself here.
			v.fail(CodeBadValue, at("users", user), "the value of user %q is the name of a secret, such as STAGING_PASSWORD: never the password itself", user)
		case !sc.secrets[secret]:
			v.fail(CodeReference, at("users", user), "secret %q is not declared: add it to the project's `secrets:`", secret)
		}
	}
	for i, p := range b.Except {
		base := strings.TrimRight(strings.TrimSuffix(p, "/*"), "/")
		switch {
		case base == "" && strings.HasPrefix(p, "/"):
			v.fail(CodeBadValue, at("except", i), "excepting %q would leave the whole route open: remove basic_auth instead", p)
		case !exceptPattern.MatchString(base) || hasDotSegment(base):
			v.fail(CodeBadValue, at("except", i), "%q is not a path prefix: it starts with /, has no . or .. segment and no *, %%, ;, ? or #", p)
		}
	}
}

func hasDotSegment(path string) bool {
	for s := range strings.SplitSeq(path, "/") {
		if s == "." || s == ".." {
			return true
		}
	}
	return false
}

func (v *val) routeProxy(r Route, sc *scope, keys []any) {
	at := func(more ...any) []any { return append(slices.Clone(keys), more...) }
	proxies := r.Upstream != ""
	for _, t := range routeTargets(r) {
		s, ok := sc.services[t]
		proxies = proxies || !ok || s.Kind == "container" // an unknown name is already reported
	}
	if !proxies {
		v.fail(CodeConflict, keys, "`proxy` tunes a route that reaches a container service or an upstream: this one proxies nothing")
		return
	}
	p := r.Proxy
	for _, t := range []struct {
		key string
		d   *Duration
	}{{"dial_timeout", p.DialTimeout}, {"read_timeout", p.ReadTimeout}, {"write_timeout", p.WriteTimeout}} {
		if t.d != nil && t.d.Std() <= 0 {
			v.fail(CodeBadValue, at(t.key), "%s must be more than 0: leave it out for the default", t.key)
		}
	}
	if f := p.FlushInterval; f != "" && f != FlushImmediate {
		if d, err := ParseDuration(f); err != nil || d <= 0 {
			v.fail(CodeBadValue, at("flush_interval"), "flush_interval is a duration such as 100ms, or %q", FlushImmediate)
		}
	}
	if p.MaxBody != nil && p.MaxBody.Bytes() <= 0 {
		v.fail(CodeBadValue, at("max_body"), "max_body must be more than 0: leave it out to accept any size")
	}
}

// target checks a `to`: one container or database-free service, or an ordered list of static and files services.
func (v *val) target(to StringList, sc *scope, keys []any) {
	kinds := make([]string, 0, len(to))
	for i, name := range to {
		s, ok := sc.services[name]
		if !ok {
			v.fail(CodeReference, append(slices.Clone(keys), i), "%q is not a service of this project", name)
			return
		}
		kinds = append(kinds, s.Kind)
		switch s.Kind {
		case "job", "database":
			v.fail(CodeReference, append(slices.Clone(keys), i), "%q is a %s service: a route sends visitors to a container, a static or a files service", name, s.Kind)
			return
		}
	}
	if len(to) > 1 {
		for i, kd := range kinds {
			if kd == "container" {
				v.fail(CodeConflict, append(slices.Clone(keys), i), "a list of sources holds static and files services only: use `paths` to put a container next to files")
				return
			}
		}
	}
	seen := map[string]bool{}
	for i, name := range to {
		if seen[name] {
			v.fail(CodeDuplicate, append(slices.Clone(keys), i), "%q is listed twice", name)
		}
		seen[name] = true
	}
}

func validHost(h string) bool {
	h = strings.ReplaceAll(h, "{pr}", "0")
	h = strings.TrimPrefix(h, "*.")
	return domainPattern.MatchString(h)
}

func validCIDR(s string) bool {
	if _, _, err := net.ParseCIDR(s); err == nil {
		return true
	}
	return net.ParseIP(s) != nil
}

// ---- environments ---------------------------------------------------------------------------------------------------

// Env is one environment of a project with its patches applied: what an agent runs for it.
type Env struct {
	Name string
	// Server is the server the environment lives on; "" is the server that holds the file.
	Server string
	// Generated is true for a template that produces one environment per event (per: pull_request).
	Generated bool
	// Template and PullRequest are set on the instance of a template (Project.Instantiate): the environment that
	// generated it and the number of its pull request. Such an environment is concrete: Generated is false.
	Template    string
	PullRequest int
	Enabled     bool
	Gate        string
	// Approvals and SelfApproval are the environment's own (see ApprovalsOf for what holds for a service).
	Approvals    *int
	SelfApproval *bool
	On           *Triggers
	TTL          *Duration
	Max          *int
	Services     map[string]*Service
	Routes       []Route
	Uses         []Use
	Secrets      []string
}

// EnvNames lists the environments of the project, "production" alone when none is declared.
func (p *Project) EnvNames() []string {
	if len(p.Environments) == 0 {
		return []string{EnvProduction}
	}
	names := make([]string, 0, len(p.Environments))
	for n := range p.Environments {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

func (v *val) environments(p *Project, sc *scope) {
	for _, name := range p.EnvNames() {
		if !ValidName(name) {
			v.fail(CodeBadValue, k("environments", name), "environment name %q must be lowercase letters, digits, '-' or '_'", name)
		}
	}
	for _, name := range p.EnvNames() {
		e := p.Environments[name]
		if e == nil {
			continue
		}
		at := func(more ...any) []any { return append([]any{"environments", name}, more...) }
		if e.Server != "" && !ValidName(e.Server) {
			v.fail(CodeBadValue, at("server"), "server name %q must be lowercase letters, digits, '-' or '_'", e.Server)
		}
		if e.Gate != "" && e.Gate != "manual" {
			v.fail(CodeBadValue, at("gate"), "gate must be \"manual\"")
		}
		v.approvals(e.Gate, e.Approvals, e.SelfApproval, at())
		switch e.Per {
		case "", PerPullRequest:
		default:
			v.fail(CodeBadValue, at("per"), "per must be %q", PerPullRequest)
		}
		if e.Per == "" && (e.TTL != nil || e.Max != nil) {
			v.fail(CodeConflict, at(), "ttl and max belong to a generated environment: add `per: pull_request`")
		}
		if e.Per != "" && e.From == "" {
			v.fail(CodeRequired, at("from"), "a generated environment copies another: add `from: <environment>`")
		}
		if e.TTL != nil && e.TTL.Std() < MinPreviewTTL {
			v.fail(CodeBadValue, at("ttl"), "ttl must be at least 1m")
		}
		if e.Max != nil && (*e.Max < 1 || *e.Max > MaxPreviewMax) {
			v.fail(CodeBadValue, at("max"), "max must be between 1 and %d", MaxPreviewMax)
		}
		if e.From != "" {
			if _, ok := p.Environments[e.From]; !ok && !(e.From == EnvProduction && len(p.Environments) == 0) {
				v.fail(CodeReference, at("from"), "environment %q does not exist", e.From)
			}
		}
		v.triggers(e.On, &Common{Kind: "container"}, at("on"))
		for i, s := range e.Secrets {
			if !sc.secrets[s] {
				v.fail(CodeReference, at("secrets", i), "secret %q is not declared: add it to the project's `secrets:`", s)
			}
		}
		v.uses(e.Uses, sc, nil, at("uses"))

		env, issues := p.resolve(name, map[string]bool{})
		for _, is := range issues {
			v.out = append(v.out, is)
		}
		if env == nil {
			continue
		}
		v.checkEnv(p, env, sc, at)
	}
}

// Previews are limited like today's: how many, and how long they live.
const (
	MinPreviewTTL = time.Minute
	MaxPreviewMax = 100
)

// checkEnv validates an environment once its patches are applied: the routes against the services it really has, and
// every patched service.
func (v *val) checkEnv(p *Project, env *Env, sc *scope, at func(...any) []any) {
	esc := &scope{p: p, services: env.Services, routed: map[string]bool{}, secrets: sc.secrets, volumes: sc.volumes, previews: env.Generated}
	for _, r := range env.Routes {
		for _, t := range routeTargets(r) {
			esc.routed[t] = true
		}
	}
	e := p.Environments[env.Name]
	if e != nil && len(e.Routes) > 0 {
		v.routes(e.Routes, esc, at("routes"))
		for _, r := range e.Routes {
			if env.Generated && !strings.Contains(strings.Join(r.AllHosts(), " "), "{pr}") {
				v.fail(CodeBadValue, at("routes"), "a route of a per-pull-request environment needs {pr} in its host, or every preview would answer on the same name")
			}
		}
	}
	if e != nil {
		names := make([]string, 0, len(e.patches))
		for n := range e.patches {
			names = append(names, n)
		}
		sort.Strings(names)
		for _, n := range names {
			if s, ok := env.Services[n]; ok {
				v.service(s, esc, at("services", n))
			}
		}
	}
	// Every route of the environment must reach services on one server.
	check := func(r Route, keys []any) {
		var server string
		first := true
		for _, t := range routeTargets(r) {
			s := env.Services[t]
			if s == nil {
				continue
			}
			sv := serverOf(env, s)
			if first {
				server, first = sv, false
			} else if sv != server {
				v.fail(CodeConflict, keys, "this route reaches services on different servers (%s and %s): a route can only send traffic to the server that holds it", describeServer(server), describeServer(sv))
				return
			}
		}
	}
	for i, r := range env.Routes {
		keys := at("routes", i)
		if e == nil || len(e.Routes) == 0 {
			keys = k("routes", i)
		}
		check(r, keys)
	}
}

func serverOf(env *Env, s *Service) string {
	if c := s.Common(); c != nil && c.Server != "" {
		return c.Server
	}
	return env.Server
}

func describeServer(s string) string {
	if s == "" {
		return "the server of the file"
	}
	return s
}

// Effective returns an environment with its patches applied. "production" is the implicit environment of a project that
// declares none.
func (p *Project) Effective(name string) (*Env, Issues) {
	if p.Environments[name] == nil && !(name == EnvProduction && len(p.Environments) == 0) {
		return nil, Issues{{Severity: SeverityError, Path: p.Name, Code: CodeReference, Message: fmt.Sprintf("environment %q does not exist", name)}}
	}
	env, issues := p.resolve(name, map[string]bool{})
	return env, issues
}

// resolve builds an environment: its `from` chain first, then its own patches.
func (p *Project) resolve(name string, visiting map[string]bool) (*Env, Issues) {
	var issues Issues
	e := p.Environments[name]
	fail := func(code, format string, args ...any) {
		is := Issue{Severity: SeverityError, Path: joinPath(p.Name, "environments."+name), Code: code, Message: fmt.Sprintf(format, args...)}
		if e == nil {
			is.Path = p.Name
		}
		issues = append(issues, is)
	}
	if visiting[name] {
		fail(CodeConflict, "environments copy each other in a loop")
		return nil, issues
	}
	visiting[name] = true
	defer delete(visiting, name)

	var env *Env
	var source map[string]*Service // those of the environment it copies
	if e != nil && e.From != "" {
		if _, ok := p.Environments[e.From]; !ok && !(e.From == EnvProduction && len(p.Environments) == 0) {
			return nil, issues
		}
		base, is := p.resolve(e.From, visiting)
		issues = append(issues, is...)
		if base == nil {
			return nil, issues
		}
		cp := *base
		cp.Services = map[string]*Service{}
		for n, s := range base.Services {
			cp.Services[n] = s
		}
		source = base.Services
		env = &cp
		env.Name = name
		if e.Per != "" {
			shared := env.Uses
			if e.Uses != nil { // the template says itself what its services use
				shared = nil
			}
			env.Routes, env.Uses, env.Secrets = nil, nil, nil
			for n, s := range base.Services {
				bare, err := previewService(s, shared, e.patches[n], base.Services)
				if err != nil {
					issues = append(issues, issuesFromYAML(err, joinPath(p.Name, "environments."+name+".services."+n))...)
					continue
				}
				env.Services[n] = bare
			}
		}
	} else {
		env = &Env{Name: name, Enabled: p.IsEnabled(), Services: map[string]*Service{}, Routes: p.Routes, Uses: p.Uses, Secrets: p.Secrets}
		for n, s := range p.Services {
			env.Services[n] = s
		}
	}
	if e == nil {
		return env, issues
	}
	env.Generated = e.Per != ""
	if e.Server != "" {
		env.Server = e.Server
	}
	if e.Enabled != nil {
		env.Enabled = *e.Enabled && p.IsEnabled()
	}
	if e.Gate != "" {
		env.Gate, env.Approvals, env.SelfApproval = e.Gate, e.Approvals, e.SelfApproval
	}
	if e.On != nil {
		env.On = e.On
	}
	if e.TTL != nil {
		env.TTL = e.TTL
	}
	if e.Max != nil {
		env.Max = e.Max
	}
	if e.Routes != nil {
		env.Routes = e.Routes
	}
	env.Uses = append(slices.Clone(env.Uses), e.Uses...)
	env.Secrets = append(slices.Clone(env.Secrets), e.Secrets...)

	names := make([]string, 0, len(e.patches))
	for n := range e.patches {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		base, ok := env.Services[n]
		patch := e.patches[n]
		if !ok {
			is := Issue{Severity: SeverityError, Path: joinPath(p.Name, "environments."+name+".services."+n), Code: CodeReference,
				Message: fmt.Sprintf("service %q does not exist: an environment patches existing services, it does not add one", n)}
			if patch != nil {
				is.Line = patch.Line
			}
			issues = append(issues, is)
			continue
		}
		merged, is := mergeService(p, name, n, base, patch)
		issues = append(issues, is...)
		if merged != nil && env.Generated {
			if port := previewPorts(source[n], merged); port > 0 {
				issues = append(issues, Issue{Severity: SeverityError, Path: joinPath(p.Name, "environments."+name+".services."+n+".run.port"), Line: deref(patch).Line, Code: CodeConflict,
					Message: fmt.Sprintf("a preview on the host network would listen on port %d, which %s uses: give it two other ports in `run.port.host`, or remove `run.network` so that it has a network of its own", port, e.From)})
			}
		}
		if merged != nil {
			env.Services[n] = merged
		}
	}
	if env.Generated {
		for n, s := range env.Services {
			switch s.Kind {
			case "container", "static", "files":
			default:
				delete(env.Services, n)
			}
		}
	}
	return env, issues
}

// mergeService applies the patch of an environment over a service: maps merge deeply, everything else is replaced. The
// result is read like any service, so its unknown keys are refused.
func mergeService(p *Project, envName, name string, base *Service, patch *yaml.Node) (*Service, Issues) {
	if patch == nil || base.node == nil {
		return base, nil
	}
	patch = deref(patch)
	root := joinPath(p.Name, "environments."+envName+".services."+name)
	if patch.Kind != yaml.MappingNode {
		return nil, Issues{{Severity: SeverityError, Path: root, Line: patch.Line, Code: CodeBadValue, Message: "a patch is a mapping of the keys to change"}}
	}
	if kd := text(patch, "kind"); kd != "" && kd != base.Kind {
		return nil, Issues{{Severity: SeverityError, Path: root + ".kind", Line: value(patch, "kind").Line, Code: CodeConflict, Message: fmt.Sprintf("a patch cannot change the kind of a service (%s)", base.Kind)}}
	}
	merged := mergeNodes(base.node, patch)
	w := &walker{root: root}
	w.service(merged, "")
	if len(w.out) > 0 {
		return nil, w.out
	}
	var s Service
	if err := merged.Decode(&s); err != nil {
		return nil, issuesFromYAML(err, root)
	}
	s.Name = name
	return &s, nil
}

// mergeNodes returns a copy of base with patch laid over it: mappings merge key by key, anything else is replaced.
func mergeNodes(base, patch *yaml.Node) *yaml.Node {
	base, patch = deref(base), deref(patch)
	if base == nil || patch == nil {
		return patch
	}
	if base.Kind != yaml.MappingNode || patch.Kind != yaml.MappingNode {
		return patch
	}
	out := *base
	out.Content = slices.Clone(base.Content)
	for i := 0; i+1 < len(patch.Content); i += 2 {
		pk, pv := patch.Content[i], patch.Content[i+1]
		replaced := false
		for j := 0; j+1 < len(out.Content); j += 2 {
			if out.Content[j].Value == pk.Value {
				out.Content[j+1] = mergeNodes(out.Content[j+1], pv)
				replaced = true
				break
			}
		}
		if !replaced {
			out.Content = append(out.Content, pk, pv)
		}
	}
	return &out
}
