package model

import (
	"fmt"
	"maps"
	"slices"
	"sort"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"
)

// Instance is one service of one environment that applies to a server: what an engine deploys, keeps and serves. Its
// parts are shared with the configuration and must not be changed.
type Instance struct {
	Ref     Ref
	Project *Project
	Env     *Env
	Service *Service
	// BuildOnly marks a service this server builds for another one (see BuildEnvInstances): it is never run, routed or
	// listed here, and a deployment of it ends when the image is built.
	BuildOnly bool
}

// Enabled is false when the project, the environment or the service is stopped by its file.
func (i Instance) Enabled() bool {
	c := i.Service.Common()
	return i.Env.Enabled && c != nil && c.IsEnabled()
}

// Instances lists every service of every declared environment that applies to this server, ordered by project, environment
// and service. An environment or a service applies when it names this server, or no server at all (it is then the server
// that holds the file). The environments a template generates (per: pull_request) are not listed: they live in the
// agent's store, and Instantiate builds one when a pull request asks for it. Stopped ones are listed too (see Enabled):
// something that was running must be stopped, not forgotten.
func (c *Config) Instances() []Instance {
	var out []Instance
	for _, p := range c.Projects {
		for _, name := range p.EnvNames() {
			env, _ := p.Effective(name)
			if env == nil || env.Generated {
				continue
			}
			out = append(out, c.EnvInstances(p, env)...)
		}
	}
	sort.SliceStable(out, func(a, b int) bool {
		x, y := out[a].Ref, out[b].Ref
		if x.Project != y.Project {
			return x.Project < y.Project
		}
		if x.Env != y.Env {
			return x.Env < y.Env
		}
		return x.Service < y.Service
	})
	return out
}

// EnvInstances lists the services of one environment of p (a declared one, or the instance of a template) that apply to
// this server, by service name.
func (c *Config) EnvInstances(p *Project, env *Env) []Instance {
	var out []Instance
	for _, name := range sortedKeys(env.Services) {
		s := env.Services[name]
		if s.Common() == nil || !c.onThisServer(serverOf(env, s), c.Server) {
			continue
		}
		out = append(out, Instance{Ref: Of(p.Name, name, env.Name), Project: p, Env: env, Service: c.withBackupDefaults(s)})
	}
	return out
}

// withBackupDefaults gives the backups of a database the keys and destinations of platform.backups where its file names
// none. The service is copied: what was read from the file stays as written.
func (c *Config) withBackupDefaults(s *Service) *Service {
	db, _ := s.Spec.(*Database)
	if db == nil || db.Backups == nil || c.Server == nil || c.Server.Platform == nil || c.Server.Platform.Backups == nil {
		return s
	}
	def, b := c.Server.Platform.Backups, *db.Backups
	if len(b.Recipients) == 0 {
		b.Recipients = def.Recipients
	}
	if len(b.Destinations) == 0 {
		b.Destinations = def.Destinations
	}
	spec, out := *db, *s
	spec.Backups, out.Spec = &b, &spec
	return &out
}

// BuildEnvInstances lists the services of one environment of p that this server only BUILDS: a container service whose
// build block names this server (`build.on`) and that runs on another one. A deployment of such an instance builds the
// image and stops there (see Instance.BuildOnly); the image is then handed to the server that runs the service. A service
// that runs here builds here, whatever its `build.on` says.
func (c *Config) BuildEnvInstances(p *Project, env *Env) []Instance {
	if c.Server == nil || c.Server.Name == "" {
		return nil
	}
	var out []Instance
	for _, name := range sortedKeys(env.Services) {
		s := env.Services[name]
		ct, _ := s.Spec.(*Container)
		if ct == nil || ct.Build == nil || ct.Build.On != c.Server.Name || s.Common() == nil || c.onThisServer(serverOf(env, s), c.Server) {
			continue
		}
		out = append(out, Instance{Ref: Of(p.Name, name, env.Name), Project: p, Env: env, Service: s, BuildOnly: true})
	}
	return out
}

// BuildInstances lists the build-only instances of every declared environment, ordered like Instances.
func (c *Config) BuildInstances() []Instance {
	var out []Instance
	for _, p := range c.Projects {
		for _, name := range p.EnvNames() {
			env, _ := p.Effective(name)
			if env == nil || env.Generated {
				continue
			}
			out = append(out, c.BuildEnvInstances(p, env)...)
		}
	}
	return out
}

// GatesImages says some service of the configuration refuses images by their vulnerabilities, in any environment,
// generated ones included.
func (c *Config) GatesImages() bool {
	for _, p := range c.Projects {
		for _, name := range p.EnvNames() {
			env, _ := p.Effective(name)
			if env == nil {
				continue
			}
			for _, s := range env.Services {
				if ct, _ := s.Spec.(*Container); ct != nil && ct.Run != nil && ct.Run.Vulnerabilities != nil && ct.Run.Vulnerabilities.Block != "" {
					return true
				}
			}
		}
	}
	return false
}

// EnvOf is an environment of a project.
type EnvOf struct {
	Project *Project
	Env     *Env
}

// RouteOnly lists the declared environments that have routes and no service on this server: they send visitors to an
// address Keelson does not run (an `upstream`) or redirect. Nothing is deployed for them, yet the proxy must serve them.
func (c *Config) RouteOnly() []EnvOf {
	var out []EnvOf
	for _, p := range c.Projects {
		for _, name := range p.EnvNames() {
			env, _ := p.Effective(name)
			if env == nil || env.Generated || len(env.Routes) == 0 || !c.appliesHere(env) || len(c.EnvInstances(p, env)) > 0 {
				continue
			}
			out = append(out, EnvOf{Project: p, Env: env})
		}
	}
	return out
}

// appliesHere says some part of the environment is placed on this server.
func (c *Config) appliesHere(env *Env) bool {
	if c.onThisServer(env.Server, c.Server) {
		return true
	}
	for _, s := range env.Services {
		if s.Common() != nil && c.onThisServer(serverOf(env, s), c.Server) {
			return true
		}
	}
	return false
}

// onThisServer says an environment or a service placed on `placed` is this server's: no placement means the server that
// holds the file.
func (c *Config) onThisServer(placed string, srv *Server) bool {
	return placed == "" || srv == nil || srv.Name == "" || placed == srv.Name
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// ---- previews -----------------------------------------------------------------------------------------------------

// PreviewEnvName is the name of the environment of pull request pr: pr-<number>.
func PreviewEnvName(pr int) string { return "pr-" + strconv.Itoa(pr) }

// ParsePreviewEnv reads the pull request number out of "pr-<number>"; ok is false for any other name.
func ParsePreviewEnv(name string) (pr int, ok bool) {
	digits, found := strings.CutPrefix(name, "pr-")
	if !found {
		return 0, false
	}
	n, err := strconv.Atoi(digits)
	if err != nil || !ValidPreviewNumber(n) || strconv.Itoa(n) != digits {
		return 0, false
	}
	return n, true
}

// ValidPreviewNumber reports whether n can be the number of a pull request instance.
func ValidPreviewNumber(n int) bool { return n >= 1 && n <= MaxPreviewNumber }

// previewPlaceholder stands for the pull request number in the hosts of a route.
const previewPlaceholder = "{pr}"

// previewDrops are the keys of a service a generated environment does not inherit from the environment it copies. They
// hold what could reach production: variables, secrets and uses (a connection or a database of production), volumes and
// published ports (its data and its ports; for the host network, see previewNetwork), the release steps and publications, and what only visitors need (soak, verify,
// canary, analysis, replicas). The template patches them back in when a preview really needs one. A managed database and
// another container are used all the same, since a preview has its own (see previewService).
var previewDrops = [][]string{
	{"env"}, {"env_file"}, {"secrets"}, {"uses"}, {"self"}, {"replicas"},
	{"before_activate"}, {"after_activate"}, {"publish"},
	{"run", "volumes"}, {"run", "publish"}, {"run", "soak"}, {"run", "verify"}, {"run", "canary"}, {"run", "analysis"}, {"run", "balance"},
}

// previewService is the service without what a generated environment does not inherit (previewDrops). One that uses managed
// databases keeps those, and the steps that migrate them: each preview has its own, created empty and dropped with it. So
// does one that uses another container of the project.
func previewService(s *Service, shared []Use, patch *yaml.Node, siblings map[string]*Service) (*Service, error) {
	if s.node == nil {
		return s, nil
	}
	n := s.node
	for _, path := range previewDrops {
		n = without(n, path)
	}
	n = previewNetwork(n, patch)
	if own, databases := ownUses(s, shared, patch, siblings); len(own) > 0 {
		n = with(n, "uses", own)
		if steps := previewSteps(value(s.node, "before_activate")); databases && len(steps) > 0 {
			n = with(n, "before_activate", steps)
		}
	}
	var out Service
	if err := n.Decode(&out); err != nil {
		return nil, err
	}
	out.Name = s.Name
	return &out, nil
}

// previewNetwork takes a service off the host network, where the ports of its file are those production listens on: a
// preview has a network of its own, on which it listens on the first of the two host ports, said in the same variable. The
// template keeps the host network by asking for it, or by giving the service host ports (see previewPorts).
func previewNetwork(n, patch *yaml.Node) *yaml.Node {
	run, own := value(n, "run"), value(patch, "run")
	if text(run, "network") != "host" || value(own, "network") != nil || value(value(own, "port"), "host") != nil {
		return n
	}
	n = without(n, []string{"run", "network"})
	pair := items(value(value(run, "port"), "host"))
	if len(pair) == 0 {
		return n
	}
	port := deref(pair[0])
	name := text(value(run, "port"), "env")
	if name == "" {
		name = DefaultPortEnv
	}
	n = withValue(n, "run", withValue(value(n, "run"), "port", port))
	// `env` was dropped with what is production's: this is the only variable, and the template's go over it.
	return withValue(n, "env", &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map", Line: port.Line, Content: []*yaml.Node{
		scalar(name, port.Line), scalar(port.Value, port.Line),
	}})
}

// previewPorts says which port of the host a preview would share with the environment it copies, 0 when none: the visitors of
// one would reach the other.
func previewPorts(source, preview *Service) int {
	from, to := hostNetworkPorts(source), hostNetworkPorts(preview)
	for _, port := range to {
		if slices.Contains(from, port) {
			return port
		}
	}
	return 0
}

// hostNetworkPorts are the ports a service listens on on the host network, nil on any other.
func hostNetworkPorts(s *Service) []int {
	ct, _ := s.Spec.(*Container)
	if ct == nil || ct.Run == nil || ct.Run.Network != "host" {
		return nil
	}
	if ct.Run.Port.Container > 0 {
		return append(slices.Clone(ct.Run.Port.Host), ct.Run.Port.Container)
	}
	return ct.Run.Port.Host
}

// ManagedEngine is the engine of a database the agent creates itself on a server of the platform, "" for any other service.
func (s *Service) ManagedEngine() string {
	if s == nil {
		return ""
	}
	if db, _ := s.Spec.(*Database); db != nil && db.Managed {
		return db.Engine
	}
	return ""
}

// ownUses are the uses, as nodes, of the managed databases and the containers a container service reaches in the environment
// that is copied, by itself or through its project (shared), and whether one is a database. A template that says itself what the service uses, or gives the
// variable another value, has its own database for the previews: it gets no other.
func ownUses(s *Service, shared []Use, patch *yaml.Node, siblings map[string]*Service) (out []*yaml.Node, databases bool) {
	if s.Kind != "container" || s.Common() == nil || value(patch, "uses") != nil || value(patch, "env_file") != nil {
		return nil, false
	}
	given := map[string]bool{}
	if env := deref(value(patch, "env")); env != nil {
		for i := 0; i+1 < len(env.Content); i += 2 {
			given[env.Content[i].Value] = true
		}
	}
	for _, secret := range items(value(patch, "secrets")) {
		given[deref(secret).Value] = true
	}
	for _, u := range slices.Concat(shared, s.Common().Uses) {
		key, name := "database", u.Database
		if u.Service != "" {
			key, name = "service", u.Service
		}
		used := siblings[name]
		if used == nil || used == s || key == "database" && used.ManagedEngine() == "" || key == "service" && used.Kind != "container" {
			continue
		}
		if !used.Common().IsEnabled() || used.Common().Server != s.Common().Server {
			continue
		}
		variables := u.AddressVariables()
		env := &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map", Line: u.Line}
		for _, field := range slices.Sorted(maps.Keys(variables)) {
			if !given[variables[field]] {
				env.Content = append(env.Content, scalar(field, u.Line), scalar(variables[field], u.Line))
			}
		}
		if len(env.Content) == 0 {
			continue
		}
		databases = databases || key == "database"
		content := []*yaml.Node{scalar(key, u.Line), scalar(name, u.Line), scalar("env", u.Line), env}
		if u.Scheme != "" {
			content = append(content, scalar("scheme", u.Line), scalar(u.Scheme, u.Line))
		}
		out = append(out, &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map", Line: u.Line, Content: content})
	}
	return out, databases
}

func scalar(v string, line int) *yaml.Node {
	return &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: v, Line: line}
}

// previewSteps are the steps before the activation that a preview runs on its own database: the commands, without the
// variables and secrets written for production. A backup has nothing to save, a call or a command on the server reaches
// what is not the preview's, and a rehearsal is for a database that holds something.
func previewSteps(list *yaml.Node) []*yaml.Node {
	var out []*yaml.Node
	for _, step := range items(list) {
		if value(step, "run") == nil {
			continue
		}
		for _, path := range [][]string{{"secrets"}, {"rehearse"}, {"run", "env"}} {
			step = without(step, path)
		}
		out = append(out, step)
	}
	return out
}

// withValue returns a copy of a mapping whose key holds v, added when it is not there.
func withValue(n *yaml.Node, key string, v *yaml.Node) *yaml.Node {
	cp := *deref(n)
	cp.Content = slices.Clone(cp.Content)
	if _, _, i := entry(&cp, key); i >= 0 {
		cp.Content[i+1] = v
	} else {
		cp.Content = append(cp.Content, scalar(key, v.Line), v)
	}
	return &cp
}

// with returns a copy of a mapping with one more key, which it does not have, that holds a list.
func with(n *yaml.Node, key string, list []*yaml.Node) *yaml.Node {
	cp := *deref(n)
	line := cp.Line
	if len(list) > 0 && list[0].Line > 0 {
		line = list[0].Line
	}
	cp.Content = append(slices.Clone(cp.Content), scalar(key, line), &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq", Line: line, Content: list})
	return &cp
}

// PreviewDatabases lists the managed databases the previews of each template have of their own on this server. They are
// given under the environment of the template, which is Generated: those of a pull request exist with its preview.
func (c *Config) PreviewDatabases() []Instance {
	var out []Instance
	for _, p := range c.Projects {
		for _, name := range p.EnvNames() {
			env, _ := p.Effective(name)
			if env == nil || !env.Generated {
				continue
			}
			seen := map[string]bool{}
			for _, in := range c.EnvInstances(p, env) {
				for _, u := range slices.Concat(env.Uses, in.Service.Common().Uses) {
					if db := p.Services[u.Database]; db.ManagedEngine() != "" && !seen[u.Database] {
						seen[u.Database] = true
						out = append(out, Instance{Ref: Of(p.Name, u.Database, name), Project: p, Env: env, Service: db})
					}
				}
			}
		}
	}
	return out
}

// without returns a mapping without the key at path. The mappings on the way are copied, n is never changed.
func without(n *yaml.Node, path []string) *yaml.Node {
	n = deref(n)
	_, v, i := entry(n, path[0])
	if i < 0 {
		return n
	}
	cp := *n
	cp.Content = slices.Clone(n.Content)
	if len(path) == 1 {
		cp.Content = slices.Delete(cp.Content, i, i+2)
		return &cp
	}
	cp.Content[i+1] = without(v, path[1:])
	return &cp
}

// Instantiate builds the environment of pull request pr from a generated environment (per: pull_request): named pr-<n>,
// with the services of the template that can run for a pull request (container, static, files), its own routes with {pr}
// replaced by the number, and nothing of the environment it copies that could reach production (see previewDrops). The
// managed databases its services use are its own, under its name. It is concrete: Generated is false, Template and
// PullRequest say where it comes from.
func (p *Project) Instantiate(template string, pr int) (*Env, error) {
	if !ValidPreviewNumber(pr) {
		return nil, fmt.Errorf("%d is not a pull request number: it is between 1 and %d", pr, MaxPreviewNumber)
	}
	if e := p.Environments[template]; e == nil || e.Per != PerPullRequest {
		return nil, fmt.Errorf("environment %q of project %q does not generate environments per pull request", template, p.Name)
	}
	tpl, issues := p.resolve(template, map[string]bool{})
	if tpl == nil || len(issues) > 0 {
		return nil, fmt.Errorf("environment %q of project %q does not resolve: %w", template, p.Name, issues)
	}
	env := *tpl
	env.Name = PreviewEnvName(pr)
	env.Generated = false
	env.Template = template
	env.PullRequest = pr
	env.Services = maps.Clone(tpl.Services)
	number := strconv.Itoa(pr)
	env.Routes = make([]Route, len(tpl.Routes))
	for i, r := range tpl.Routes {
		r.Host = strings.ReplaceAll(r.Host, previewPlaceholder, number)
		r.Hosts = slices.Clone(r.Hosts)
		for j := range r.Hosts {
			r.Hosts[j] = strings.ReplaceAll(r.Hosts[j], previewPlaceholder, number)
		}
		env.Routes[i] = r
	}
	return &env, nil
}
