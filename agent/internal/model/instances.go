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
// host ports (its data and its ports), the release steps and publications, and what only visitors need (soak, verify,
// canary, analysis, replicas). The template patches them back in when a preview really needs one.
var previewDrops = [][]string{
	{"env"}, {"env_file"}, {"secrets"}, {"uses"}, {"self"}, {"replicas"},
	{"before_activate"}, {"after_activate"}, {"publish"},
	{"run", "volumes"}, {"run", "publish"}, {"run", "soak"}, {"run", "verify"}, {"run", "canary"}, {"run", "analysis"}, {"run", "balance"},
}

// bareService is the service without what a generated environment does not inherit (previewDrops).
func bareService(s *Service) (*Service, error) {
	if s.node == nil {
		return s, nil
	}
	n := s.node
	for _, path := range previewDrops {
		n = without(n, path)
	}
	var out Service
	if err := n.Decode(&out); err != nil {
		return nil, err
	}
	out.Name = s.Name
	return &out, nil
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
// replaced by the number, and nothing of the environment it copies that could reach production (see previewDrops). It is
// concrete: Generated is false, Template and PullRequest say where it comes from.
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
