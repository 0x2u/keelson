package secrets

import (
	"cmp"
	"slices"

	"github.com/0x2u/keelson/agent/internal/model"
)

// The usage graph says who uses what, from the files alone: a change to a secret or a connection marks only the users as
// stale. A user is a model.Ref: the service of an environment that receives it, or, for what is not a service's (the
// notification channels and the registries of the server, the notification channels of a project), a Ref with an empty
// Service: with an empty Project too for the server. An environment generated from a template (`per: pull_request`) is
// named by the template; its instances are the template's users.
//
// Only what this server runs is counted: an environment or a service placed on another server does not use the secrets
// and the connections of this one.

// Usage lists, for every connection a file names, who uses it: a service through `uses` (its own, its environment's, its
// project's) or through a `publish` target or a backup destination, the project through its notification channels, the
// server through its channels and registries. Users are sorted and listed once.
func Usage(cfg *model.Config) map[string][]model.Ref {
	users := map[string][]model.Ref{}
	use := func(connection string, who model.Ref) {
		if connection != "" {
			users[connection] = append(users[connection], who)
		}
	}
	var backups []model.Destination // where a database backs up when its section names nowhere
	if srv := cfg.Server; srv != nil {
		if srv.Platform != nil && srv.Platform.Backups != nil {
			backups = srv.Platform.Backups.Destinations
		}
		if srv.Notifications != nil {
			for _, c := range srv.Notifications.Channels {
				use(c, model.Ref{})
			}
		}
		for _, c := range srv.Registries {
			use(c, model.Ref{})
		}
	}
	for _, p := range cfg.Projects {
		if p.Notifications != nil {
			for _, c := range p.Notifications.Channels {
				use(c, model.Ref{Project: p.Name})
			}
		}
	}
	visit(cfg, func(ref model.Ref, svc *model.Service, env *model.Env) {
		for _, u := range env.Uses {
			use(u.Connection, ref)
		}
		for _, u := range svc.Common().Uses {
			use(u.Connection, ref)
		}
		switch sp := svc.Spec.(type) {
		case *model.Container:
			publishers(sp.Publish, ref, use)
		case *model.Static:
			publishers(sp.Publish, ref, use)
		case *model.Files:
			publishers(sp.Publish, ref, use)
		case *model.Database:
			if sp.Backups != nil {
				dests := sp.Backups.Destinations
				if len(dests) == 0 {
					dests = backups
				}
				for _, d := range dests {
					use(d.Connection, ref)
				}
			}
		}
	})
	for c, refs := range users {
		users[c] = sortedRefs(refs)
	}
	return users
}

func publishers(targets []model.PublishTarget, ref model.Ref, use func(string, model.Ref)) {
	for _, t := range targets {
		use(t.Connection, ref)
	}
}

// SecretUsers lists the services that receive the secret name: the ones whose `secrets:` list it, whose steps list it,
// or whose HTTP action takes it as its bearer token. Sorted, each once.
func SecretUsers(cfg *model.Config, name string) []model.Ref {
	var users []model.Ref
	visit(cfg, func(ref model.Ref, svc *model.Service, _ *model.Env) {
		if slices.Contains(secretsOf(svc), name) {
			users = append(users, ref)
		}
	})
	return sortedRefs(users)
}

// secretsOf lists the secret names a service touches.
func secretsOf(svc *model.Service) []string {
	names := slices.Clone(svc.Common().Secrets)
	var steps []model.Step
	switch sp := svc.Spec.(type) {
	case *model.Container:
		steps = slices.Concat(sp.BeforeBuild, sp.BeforeActivate, sp.AfterActivate)
	case *model.Static:
		steps = slices.Concat(sp.BeforeBuild, sp.BeforeActivate, sp.AfterActivate)
	case *model.Files:
		steps = slices.Concat(sp.BeforeBuild, sp.BeforeActivate, sp.AfterActivate, sp.Steps)
	case *model.Job:
		if b := bearer(sp.Action); b != "" {
			names = append(names, b)
		}
	}
	for _, st := range steps {
		names = append(names, st.Secrets...)
		if b := bearer(st.Action); b != "" {
			names = append(names, b)
		}
	}
	return names
}

func bearer(a model.Action) string {
	if a.HTTP != nil && a.HTTP.Bearer != nil {
		return a.HTTP.Bearer.Secret
	}
	return ""
}

// visit calls fn for every service of every environment of every project of cfg that this server runs.
func visit(cfg *model.Config, fn func(ref model.Ref, svc *model.Service, env *model.Env)) {
	for _, p := range cfg.Projects {
		for _, envName := range p.EnvNames() {
			env, _ := p.Effective(envName)
			if env == nil || !runsHere(cfg.Server, env.Server) {
				continue
			}
			for name, svc := range env.Services {
				c := svc.Common()
				if c == nil || !runsHere(cfg.Server, serviceServer(env, c)) {
					continue
				}
				fn(model.Of(p.Name, name, envName), svc, env)
			}
		}
	}
}

func serviceServer(env *model.Env, c *model.Common) string {
	if c.Server != "" {
		return c.Server
	}
	return env.Server
}

// runsHere says a thing placed on `placed` is this server's: no placement means the server that holds the file.
func runsHere(srv *model.Server, placed string) bool {
	return placed == "" || srv == nil || srv.Name == "" || placed == srv.Name
}

// sortedRefs sorts refs by project, service, environment, each once.
func sortedRefs(refs []model.Ref) []model.Ref {
	slices.SortFunc(refs, func(a, b model.Ref) int {
		return cmp.Or(cmp.Compare(a.Project, b.Project), cmp.Compare(a.Service, b.Service), cmp.Compare(a.Env, b.Env))
	})
	return slices.Compact(refs)
}
