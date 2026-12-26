package model

import (
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// Validation of a document by itself. Everything that needs another file (the connections of a server, the hosts of the
// other projects, the privileges a server grants) is checked by Config.Check, not here: a project file is valid or not
// whatever server it lands on.

// ValidName reports whether s is a well-formed project, service, environment or volume name.
func ValidName(s string) bool { return namePattern.MatchString(s) }

// Events a notification may name.
var knownEvents = []string{
	"deployment.succeeded", "deployment.failed", "deployment.rolled_back", "deployment.rollback_failed", "deployment.pending_approval",
	"service.down", "service.degraded", "service.recovered", "job.failed", "job.recovered", "job.missed",
	"certificate.expiring", "certificate.renewed", "proxy.drifted", "engine.down", "engine.recovered",
	"disk.high", "disk.recovered", "disk.filling", "memory.low", "agent.started", "dashboard.unreachable", "dashboard.recovered",
	"traffic.errors", "traffic.recovered", "image.outdated", "image.vulnerable", "server.unreachable", "server.recovered",
	"site.unreachable", "site.recovered",
}

// KnownEvents lists the events a channel can be told about.
func KnownEvents() []string { return slices.Clone(knownEvents) }

// val collects the issues of one document and finds the line of a key from the path to it.
type val struct {
	root string
	node *yaml.Node
	out  []Issue
}

// at finds the node a path of keys (strings for mapping keys, ints for sequence indexes) leads to: the deepest one that
// exists, so an issue about a missing key points at its parent.
func (v *val) at(keys ...any) *yaml.Node {
	n := deref(v.node)
	for _, k := range keys {
		if n == nil {
			break
		}
		var next *yaml.Node
		switch k := k.(type) {
		case string:
			next = deref(value(n, k))
		case int:
			if c := items(n); k >= 0 && k < len(c) {
				next = deref(c[k])
			}
		}
		if next == nil {
			break
		}
		n = next
	}
	return n
}

func pathOf(keys []any) string {
	var b strings.Builder
	for _, k := range keys {
		switch k := k.(type) {
		case string:
			if b.Len() > 0 {
				b.WriteByte('.')
			}
			b.WriteString(k)
		case int:
			fmt.Fprintf(&b, "[%d]", k)
		}
	}
	return b.String()
}

func (v *val) issue(sev, code string, keys []any, format string, args ...any) {
	is := Issue{Severity: sev, Path: joinPath(v.root, pathOf(keys)), Code: code, Message: fmt.Sprintf(format, args...)}
	if n := v.at(keys...); n != nil {
		is.Line = n.Line
	}
	v.out = append(v.out, is)
}

func (v *val) fail(code string, keys []any, format string, args ...any) {
	v.issue(SeverityError, code, keys, format, args...)
}

func (v *val) warn(code string, keys []any, format string, args ...any) {
	v.issue(SeverityWarning, code, keys, format, args...)
}

func k(keys ...any) []any { return keys }

// capability reports a reserved or unknown name of a family at keys.
func (v *val) capability(f Family, name string, keys []any) bool {
	if is := check(f, name); is != nil {
		is.Path = joinPath(v.root, pathOf(keys))
		if n := v.at(keys...); n != nil {
			is.Line = n.Line
		}
		v.out = append(v.out, *is)
		return false
	}
	return true
}

// ---- project --------------------------------------------------------------------------------------------------------

// scope is what a service is checked against: the project's declarations and the routes of the environment.
type scope struct {
	p        *Project
	services map[string]*Service
	routed   map[string]bool
	secrets  map[string]bool
	volumes  map[string]bool
	// previews is set for the services of an environment that generates previews.
	previews bool
}

func (p *Project) validate() Issues {
	v := &val{root: p.Name, node: p.node}
	if !ValidName(p.Name) {
		v.fail(CodeBadValue, k("project"), "project name %q must be lowercase letters, digits, '-' or '_' (at most 63 characters)", p.Name)
	}
	if p.Doc != "" && p.Doc != DocProject {
		v.fail(CodeSchema, k("kind"), "kind is %q, this document is a project", p.Doc)
	}
	switch p.Network {
	case "", NetworkPrivate, NetworkShared:
	default:
		v.fail(CodeBadValue, k("network"), "network is %q: write private (a network of the project's own) or shared", p.Network)
	}
	v.source(p.Source)

	sc := &scope{p: p, services: p.Services, routed: map[string]bool{}, secrets: map[string]bool{}, volumes: map[string]bool{}}
	for i, s := range p.Secrets {
		v.secretName(s, k("secrets", i))
		if sc.secrets[s] {
			v.fail(CodeDuplicate, k("secrets", i), "secret %q is declared twice", s)
		}
		sc.secrets[s] = true
	}
	if p.Resources != nil {
		for name := range p.Resources.Volumes {
			if !ValidName(name) {
				v.fail(CodeBadValue, k("resources", "volumes", name), "volume name %q must be lowercase letters, digits, '-' or '_'", name)
			}
			sc.volumes[name] = true
		}
	}
	if len(p.Services) == 0 && len(p.Routes) == 0 {
		v.warn(CodeRequired, nil, "the project has no service")
	}

	v.routes(p.Routes, sc, k("routes"))
	for _, r := range p.Routes {
		for _, t := range routeTargets(r) {
			sc.routed[t] = true
		}
	}
	names := make([]string, 0, len(p.Services))
	for n := range p.Services {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, name := range names {
		v.service(p.Services[name], sc, k("services", name))
	}
	v.uses(p.Uses, sc, nil, k("uses"))
	v.environments(p, sc)
	v.projectNotifications(p.Notifications)
	return v.out
}

var repoPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)

func (v *val) source(s *Source) {
	if s == nil {
		return
	}
	provider := s.Provider
	if provider == "" && s.Repo != "" {
		provider = "github"
	}
	if provider != "" {
		v.capability(FamProvider, provider, k("source", "provider"))
	}
	if s.Repo != "" && !repoPattern.MatchString(s.Repo) {
		v.fail(CodeBadValue, k("source", "repo"), "repo %q must be owner/name", s.Repo)
	}
	if s.Dir != "" && !strings.HasPrefix(s.Dir, "/") {
		v.fail(CodeBadValue, k("source", "dir"), "dir must be an absolute path on the server")
	}
	if s.Repo == "" && s.Dir == "" {
		v.fail(CodeRequired, k("source"), "a source needs a repo or a dir")
	}
}

func (v *val) secretName(s string, keys []any) {
	if !envNamePattern.MatchString(s) {
		v.fail(CodeBadValue, keys, "secret name %q must be upper case letters, digits and '_', such as API_KEY", s)
	}
}

func (v *val) projectNotifications(n *ProjectNotifications) {
	if n == nil {
		return
	}
	for i, c := range n.Channels {
		v.channel(c, k("notifications", "channels", i))
	}
	for i, e := range n.Events {
		if !slices.Contains(knownEvents, e) {
			v.fail(CodeUnknown, k("notifications", "events", i), "unknown event %q (known: %s)", e, strings.Join(knownEvents, ", "))
		}
	}
}

// channel checks a connection used as a notification channel.
func (v *val) channel(ref string, keys []any) {
	typ, _, err := SplitConnection(ref)
	if err != nil {
		v.fail(CodeBadValue, keys, "%v", err)
		return
	}
	t, ok := ConnectionTypeByName(typ)
	switch {
	case !ok:
		v.fail(CodeUnknown, keys, "unknown connection type %q (known: %s)", typ, connectionTypeNames())
	case !slices.Contains(t.Slots, "notifications"):
		v.fail(CodeBadValue, keys, "a %s connection cannot be a notification channel", typ)
	}
}

// ---- uses -----------------------------------------------------------------------------------------------------------

// uses checks the uses of a project, an environment or a service. serviceKeys is nil above a service.
// uses checks what self uses, nil for the uses of a project or of an environment.
func (v *val) uses(us []Use, sc *scope, self *Service, keys []any) {
	for i, u := range us {
		at := append(slices.Clone(keys), i)
		named := 0
		for _, n := range []string{u.Connection, u.Database, u.Service} {
			if n != "" {
				named++
			}
		}
		switch {
		case named > 1:
			v.fail(CodeConflict, at, "a use names one thing: a connection, a database or a service")
		case named == 0:
			v.fail(CodeRequired, at, "a use needs `connection:`, `database:` or `service:`")
		case u.Service != "":
			v.serviceUse(u, sc, self, slices.Clone(at))
			v.addressVariables(u, slices.Clone(at))
		case u.Database != "":
			s, ok := sc.p.Services[u.Database]
			switch {
			case !ok:
				v.fail(CodeReference, append(slices.Clone(at), "database"), "database %q is not a service of this project", u.Database)
			case s.Kind != "database":
				v.fail(CodeReference, append(slices.Clone(at), "database"), "%q is a %s service, not a database", u.Database, s.Kind)
			case sc.previews && !s.ManagedPostgres():
				v.fail(CodeReference, append(slices.Clone(at), "database"), "a preview has a database of its own, which only a `managed` PostgreSQL can give it: %q is not one", u.Database)
			}
			if u.Env.Single == "" {
				v.fail(CodeRequired, append(slices.Clone(at), "env"), "a database use needs `env:` naming the variable that receives its URL, such as DATABASE_URL")
			} else if !envNamePattern.MatchString(u.Env.Single) {
				v.fail(CodeBadValue, append(slices.Clone(at), "env"), "%q is not a variable name", u.Env.Single)
			}
			if len(u.Env.Map) > 0 {
				v.fail(CodeBadValue, append(slices.Clone(at), "env"), "a database use takes one variable name, not a map")
			}
		default:
			v.connectionUse(u, at)
		}
	}
}

func (v *val) connectionUse(u Use, at []any) {
	typ, _, err := SplitConnection(u.Connection)
	if err != nil {
		v.fail(CodeBadValue, append(slices.Clone(at), "connection"), "%v", err)
		return
	}
	ct, ok := ConnectionTypeByName(typ)
	if !ok {
		v.fail(CodeUnknown, append(slices.Clone(at), "connection"), "unknown connection type %q (known: %s)", typ, connectionTypeNames())
		return
	}
	if !slices.Contains(ct.Slots, "service") {
		v.fail(CodeBadValue, append(slices.Clone(at), "connection"), "a %s connection cannot be used by a service", typ)
		return
	}
	if u.Env.Single != "" {
		v.fail(CodeBadValue, append(slices.Clone(at), "env"), "env of a connection is a map from its fields to variable names")
		return
	}
	for field, name := range u.Env.Map {
		if !envNamePattern.MatchString(name) {
			v.fail(CodeBadValue, append(slices.Clone(at), "env", field), "%q is not a variable name", name)
		}
		if ct.Free {
			continue
		}
		if _, ok := ct.Field(field); !ok {
			v.fail(CodeUnknown, append(slices.Clone(at), "env", field), "a %s connection has no field %q (fields: %s)", typ, field, fieldNames(ct))
		}
	}
	if ct.Name == "token" && u.Env.Map["value"] == "" {
		v.fail(CodeRequired, append(slices.Clone(at), "env"), "a token use needs `env: {value: NAME}`: the variable that receives the secret")
	}
}

func fieldNames(t ConnectionType) string {
	var n []string
	for _, f := range t.Fields {
		n = append(n, f.Name)
	}
	return strings.Join(n, ", ")
}

// envSources lists the variables a service receives and from where, to refuse two sources for one name.
func envSources(c *Common, sc *scope, p *Project) map[string][]string {
	src := map[string][]string{}
	add := func(name, from string) { src[name] = append(src[name], from) }
	for name := range c.Env {
		add(name, "env")
	}
	for _, s := range c.Secrets {
		add(s, "secret "+s)
	}
	collect := func(us []Use) {
		for _, u := range us {
			switch {
			case u.Database != "" && u.Env.Single != "":
				add(u.Env.Single, "database "+u.Database)
			case u.Service != "":
				for _, name := range u.AddressVariables() {
					add(name, "service "+u.Service)
				}
			case u.Connection != "":
				typ, _, err := SplitConnection(u.Connection)
				if err != nil {
					continue
				}
				ct, ok := ConnectionTypeByName(typ)
				if !ok || ct.Free && ct.Name != "token" {
					continue
				}
				if ct.Name == "token" {
					if n := u.Env.Map["value"]; n != "" {
						add(n, "connection "+u.Connection)
					}
					continue
				}
				for _, f := range ct.Fields {
					name := u.Env.Map[f.Name]
					if name == "" {
						name = f.Env
					}
					if name != "" {
						add(name, "connection "+u.Connection)
					}
				}
			}
		}
	}
	collect(p.Uses)
	collect(c.Uses)
	return src
}

func (v *val) envConflicts(c *Common, sc *scope, keys []any) {
	src := envSources(c, sc, sc.p)
	var names []string
	for n := range src {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		if from := src[n]; len(from) > 1 {
			v.fail(CodeConflict, keys, "variable %s comes from %s: give one of them another name", n, strings.Join(from, " and "))
		}
	}
}

// validBaseURL says s is an http(s) URL pages can be appended to: no credentials, query or fragment.
func validBaseURL(s string) bool {
	u, err := url.Parse(s)
	return validURL(s) && err == nil && u.User == nil && u.RawQuery == "" && !u.ForceQuery && u.Fragment == ""
}

// validURL says s is an http(s) URL with a host.
func validURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}
