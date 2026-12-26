package model

import (
	"fmt"
	"sort"
	"strings"
)

// The registry of capabilities is the one place that says what the model can express and what the agent does today.
// Every extension point of the schema (a kind of service, a health probe, a trigger, a publication target...) is an
// entry here, and so is every key the schema reserves for later.
//
//   - Implemented (I): in scope of this rework; the loader accepts it and the agent runs it.
//   - Reserved (R): the schema knows the name and the shape, the loader refuses it with a message that says so, the
//     dashboard shows it as planned. A reserved entry is never a fake behaviour: it is a name kept free.
//
// The loader, `keelson-agent capabilities`, the API, the dashboard's menus and the generated documentation all read this
// table, and a test checks that every entry has an example (accepted for I, refused for R).

// Family groups capabilities of the same kind of extension point.
type Family string

// The families.
const (
	FamKind     Family = "kind"
	FamProbe    Family = "probe"
	FamTrigger  Family = "trigger"
	FamStep     Family = "step"
	FamPublish  Family = "publish_target"
	FamProvider Family = "source_provider"
	FamEngine   Family = "engine"
	FamRoute    Family = "route_feature"
	FamRuntime  Family = "runtime"
	// FamField is a key of the schema that is reserved: the key exists in the Go types with a `reserved:"<name>"` tag.
	FamField Family = "field"
)

// State is whether a capability is implemented.
type State string

// The states.
const (
	Implemented State = "I"
	Reserved    State = "R"
)

// Capability is one entry of the registry.
type Capability struct {
	Family  Family `json:"family"`
	Name    string `json:"name"`
	State   State  `json:"state"`
	Summary string `json:"summary"`
}

func capEntries(f Family, s State, rows ...[2]string) []Capability {
	out := make([]Capability, 0, len(rows))
	for _, r := range rows {
		out = append(out, Capability{Family: f, Name: r[0], State: s, Summary: r[1]})
	}
	return out
}

var registry = func() map[Family]map[string]Capability {
	var all []Capability
	add := func(c []Capability) { all = append(all, c...) }

	add(capEntries(FamKind, Implemented,
		[2]string{"container", "a Docker container kept running: an API, a web app, a bot, a worker"},
		[2]string{"static", "a folder of files served by the proxy, versioned behind a current link"},
		[2]string{"files", "versioned files built and published: an extension, a release, a package"},
		[2]string{"job", "a scheduled or on-demand run: an HTTP call, a container, a host command, a backup"},
		[2]string{"database", "a data store with backups: PostgreSQL, MySQL, SQLite, the files of a volume"},
	))
	add(capEntries(FamKind, Reserved, [2]string{"process", "a systemd unit or a process started by hand"}))

	add(capEntries(FamProbe, Implemented,
		[2]string{"http", "an HTTP request on the new container"},
		[2]string{"tcp", "the port accepts a connection"},
		[2]string{"exec", "a command in the container exits 0"},
		[2]string{"docker", "the image's HEALTHCHECK"},
		[2]string{"none", "no probe: the process stays up for stable_after"},
	))
	add(capEntries(FamProbe, Reserved, [2]string{"heartbeat", "the application pushes a signal; silence means down"}))

	add(capEntries(FamTrigger, Implemented,
		[2]string{"push", "a push to a branch, filtered by changed paths"},
		[2]string{"tag", "a tag that matches a glob"},
		[2]string{"pull_request", "a pull request creates a preview environment"},
		[2]string{"workflow", "deploy when a CI workflow succeeds"},
		[2]string{"watch", "publish again when the files change in the project's source directory"},
		[2]string{"image_update", "deploy a newer image of the registry by itself: the same tag rebuilt, a patch or a minor version"},
	))
	add(capEntries(FamTrigger, Reserved,
		[2]string{"schedule", "a cron schedule starts a pipeline"},
		[2]string{"webhook", "a signed POST starts a pipeline"},
		[2]string{"poll", "poll a plain git repository, no webhook needed"},
	))

	add(capEntries(FamStep, Implemented,
		[2]string{"run", "a command in a throwaway container"},
		[2]string{"host", "a command on the server, needs platform.allow: [host_steps]"},
		[2]string{"backup", "back up a database service"},
		[2]string{"http", "an HTTP call"},
	))

	add(capEntries(FamPublish, Implemented, [2]string{"local", "a versioned directory served by a route"}))
	add(capEntries(FamPublish, Reserved,
		[2]string{"s3", "an S3-compatible bucket, with prefix, ACL and CDN invalidation"},
		[2]string{"rsync", "rsync over SSH"},
		[2]string{"registry", "push an image to a container registry"},
		[2]string{"webhook", "POST the result to a URL"},
		[2]string{"git_tag", "create a git tag"},
		[2]string{"github_release", "a GitHub release with assets"},
		[2]string{"npm", "an npm package"},
		[2]string{"pypi", "a Python package"},
		[2]string{"crates", "a Rust crate"},
		[2]string{"maven", "a Maven artifact"},
		[2]string{"nuget", "a NuGet package"},
		[2]string{"rubygems", "a Ruby gem"},
		[2]string{"amo", "Firefox add-ons (AMO)"},
		[2]string{"chrome_web_store", "the Chrome Web Store"},
		[2]string{"edge_addons", "Microsoft Edge add-ons"},
		[2]string{"cloudflare_pages", "Cloudflare Pages"},
		[2]string{"cloudflare_workers", "Cloudflare Workers"},
		[2]string{"testflight", "Apple TestFlight"},
		[2]string{"play_store", "Google Play"},
	))

	add(capEntries(FamProvider, Implemented, [2]string{"github", "GitHub: webhooks and a GitHub App"}))
	add(capEntries(FamProvider, Reserved,
		[2]string{"gitlab", "GitLab webhooks and archives"},
		[2]string{"gitea", "Gitea webhooks and archives"},
		[2]string{"forgejo", "Forgejo webhooks and archives"},
		[2]string{"git", "any git remote, polled"},
		[2]string{"upload", "an archive sent by the CLI"},
	))

	add(capEntries(FamEngine, Implemented,
		[2]string{"postgres", "PostgreSQL, managed on the platform or external"},
		[2]string{"mysql", "MySQL, managed on the platform"},
		[2]string{"sqlite", "a SQLite file on a volume or on the server, backed up consistently"},
		[2]string{"volume", "the files of a named volume of the project, as a compressed tar"},
	))
	add(capEntries(FamEngine, Reserved,
		[2]string{"mariadb", "MariaDB"}, [2]string{"mongodb", "MongoDB"},
		[2]string{"redis", "Redis"}, [2]string{"clickhouse", "ClickHouse"},
	))

	add(capEntries(FamRoute, Implemented,
		[2]string{"redirect", "answer with a redirect"},
		[2]string{"upstream", "proxy to an address that is not a Keelson service"},
		[2]string{"paths", "rules by path prefix"},
		[2]string{"headers", "response headers"},
		[2]string{"tls", "serve a certificate from platform.proxy.certificates"},
		[2]string{"access.allow", "restrict a route to IP ranges"},
		[2]string{"access.basic_auth", "HTTP basic authentication on a route"},
		[2]string{"proxy", "proxy tuning: timeouts, flush interval, largest request body"},
	))

	add(capEntries(FamRuntime, Implemented,
		[2]string{"docker", "a Docker engine on the server"},
		[2]string{"private_network", "a network of its own for each project that asks for one"},
		[2]string{"migration_rehearsal", "a migration is tried on a copy of the database first"},
		[2]string{"kept_files", "the files a program built with a preset writes are kept in a volume"},
		[2]string{"service_address", "a service receives the address of another one of its project"},
	))
	add(capEntries(FamRuntime, Reserved, [2]string{"kubernetes", "a Kubernetes cluster as the target"}, [2]string{"nomad", "a Nomad cluster as the target"}))

	add(capEntries(FamField, Reserved,
		[2]string{"service.needs", "order between services of one change"},
		[2]string{"service.extends", "a template a service inherits from"},
		[2]string{"pipeline.matrix", "run a pipeline over a matrix of values"},
		[2]string{"pipeline.cache", "cache directories between runs"},
		[2]string{"pipeline.artifacts", "keep and expose build artifacts"},
		[2]string{"pipeline.tests", "read test reports"},
		[2]string{"pipeline.report", "report status back to the forge"},
		[2]string{"pipeline.window", "deploy windows and freezes"},
		[2]string{"step.runs_on", "choose the machine a step runs on by label"},
		[2]string{"step.if", "run a step conditionally"},
		[2]string{"step.needs", "dependencies between steps"},
		[2]string{"step.parallel", "run steps in parallel"},
		[2]string{"route.dns", "manage the DNS record of a route"},
		[2]string{"route.tcp", "layer 4 routing for raw TCP"},
		[2]string{"access.oidc", "OpenID Connect in front of a route"},
		[2]string{"resources.gpu", "a GPU for a container or a job"},
		[2]string{"project.owner", "the owner of a project, for access control"},
		[2]string{"server.targets", "targets other than this Docker host"},
		[2]string{"platform.events", "an outgoing event stream to other tools"},
	))

	reg := map[Family]map[string]Capability{}
	for _, c := range all {
		if reg[c.Family] == nil {
			reg[c.Family] = map[string]Capability{}
		}
		reg[c.Family][c.Name] = c
	}
	return reg
}()

// Capabilities lists the registry: the families in order, the names sorted within them.
func Capabilities() []Capability {
	var out []Capability
	for _, m := range registry {
		for _, c := range m {
			out = append(out, c)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Family != out[j].Family {
			return out[i].Family < out[j].Family
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// Lookup returns one capability.
func Lookup(f Family, name string) (Capability, bool) {
	c, ok := registry[f][name]
	return c, ok
}

// Known lists the names of a family, sorted: the implemented ones first.
func Known(f Family) []string {
	var impl, res []string
	for n, c := range registry[f] {
		if c.State == Implemented {
			impl = append(impl, n)
		} else {
			res = append(res, n)
		}
	}
	sort.Strings(impl)
	sort.Strings(res)
	return append(impl, res...)
}

func familyLabel(f Family) string {
	switch f {
	case FamPublish:
		return "publish target"
	case FamProvider:
		return "source provider"
	case FamRoute:
		return "route feature"
	case FamField:
		return "key"
	}
	return string(f)
}

// check says what the loader answers for a name of a family: nil when it is implemented, a reserved or unknown issue
// (without path and line, the caller fills them) otherwise.
func check(f Family, name string) *Issue {
	c, ok := registry[f][name]
	switch {
	case !ok:
		var impl []string
		for _, n := range Known(f) {
			if registry[f][n].State == Implemented {
				impl = append(impl, n)
			}
		}
		return &Issue{Severity: SeverityError, Code: CodeUnknown, Message: fmt.Sprintf("unknown %s %q (available: %s)", familyLabel(f), name, strings.Join(impl, ", "))}
	case c.State == Reserved:
		return &Issue{Severity: SeverityError, Code: CodeReserved, Message: fmt.Sprintf("%s %q is planned but not implemented yet (%s); see `keelson-agent capabilities`", familyLabel(f), name, c.Summary)}
	}
	return nil
}
