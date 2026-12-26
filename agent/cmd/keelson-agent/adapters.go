package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/databases"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/platformdb"
	"github.com/0x2u/keelson/agent/internal/secrets"
)

// The packages of the agent declare small interfaces for what they need from the rest, and know nothing of one another.
// The adapters below implement them over the two things they all read: the configuration in force (the non-secret half of
// the connections, the services) and the secret store (the rest). They read both at every call, so that a change of the
// configuration or a rotated secret is seen by the next run without anyone being told.

// connections implements notify.Connections, databases.Connections and platformdb.Connections.
type connections struct {
	cfg func() *model.Config
	sec *secrets.Store
}

// Fields returns the two halves of the connection "<type>/<name>": what server.yaml holds and what the secret store holds.
// ok is false when the server file does not define it.
func (c connections) Fields(name string) (nonSecret, secret map[string]string, ok bool) {
	def := c.cfg().Server.Connections[name]
	if def == nil {
		return nil, nil, false
	}
	nonSecret = def.Fields
	if def.Values != nil {
		nonSecret = def.Values
	}
	stored, err := c.sec.Connection(name)
	if err != nil && !errors.Is(err, secrets.ErrNotFound) {
		// A secret that cannot be read is as good as absent for the one who asked: the connection is then incomplete, which
		// each consumer reports in its own words.
		return nonSecret, nil, true
	}
	secret = make(map[string]string, len(stored))
	for k, v := range stored {
		secret[k] = v.Reveal()
	}
	return nonSecret, secret, true
}

// registries gives the credentials of the registries the server file lists. It implements deploy.Registries and
// steps.Registries.
type registries struct {
	cfg func() *model.Config
	sec *secrets.Store
}

// Credentials returns the login for a registry host, ok false when no registry connection names it.
func (r registries) Credentials(host string) (username, password string, ok bool, err error) {
	host = canonicalRegistry(host)
	cfg := r.cfg()
	for _, name := range cfg.Server.Registries {
		def := cfg.Server.Connections[name]
		if def == nil || canonicalRegistry(def.Fields["host"]) != host {
			continue
		}
		stored, err := r.sec.Connection(name)
		if err != nil {
			if errors.Is(err, secrets.ErrNotFound) {
				continue // defined, with no password yet: the pull is anonymous, as for a registry the file does not list
			}
			return "", "", false, err
		}
		pw, has := stored["password"]
		if !has {
			continue
		}
		return def.Fields["username"], pw.Reveal(), true, nil
	}
	return "", "", false, nil
}

// Auth returns the X-Registry-Auth value for the registry a repository lives on, "" for a public one.
func (r registries) Auth(_ context.Context, repo string) (string, error) {
	host := registryOf(repo)
	user, pass, ok, err := r.Credentials(host)
	if err != nil || !ok {
		return "", err
	}
	return docker.RegistryAuth(host, user, pass), nil
}

// registryOf is the registry a repository is pulled from: the first path element when it looks like a host, Docker Hub
// otherwise.
func registryOf(repo string) string {
	first, _, found := strings.Cut(repo, "/")
	if found && (strings.ContainsAny(first, ".:") || first == "localhost") {
		return first
	}
	return "docker.io"
}

// canonicalRegistry gives Docker Hub's several names one.
func canonicalRegistry(host string) string {
	switch strings.ToLower(strings.TrimSpace(host)) {
	case "index.docker.io", "registry-1.docker.io", "registry.hub.docker.com":
		return "docker.io"
	default:
		return strings.ToLower(strings.TrimSpace(host))
	}
}

// databaseSeam is what the engine knows of the databases of a project: the URL a service receives, and the network it
// reaches them on. It also makes a database exist when its service is deployed (deploy.DatabaseEnsurer).
type databaseSeam struct {
	pg, mysql *platformdb.Manager
	dbs       *databases.Service
}

// of is the server that holds a declared database.
func (d databaseSeam) of(ref model.Ref) *platformdb.Manager {
	if d.mysql.Manages(ref) {
		return d.mysql
	}
	return d.pg
}

// URL is the connection URL of a managed database service, on the port of the host when the service runs on its network.
func (d databaseSeam) URL(ref model.Ref, onHost bool) (string, error) {
	if !onHost {
		return d.of(ref).URL(ref)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return d.of(ref).HostURL(ctx, ref)
}

// Network is the Docker network the managed database servers are on: a database that has a URL is reached on it.
func (d databaseSeam) Network(ref model.Ref) string {
	if _, err := d.of(ref).URL(ref); err != nil {
		return ""
	}
	return platformdb.Network
}

// Attach puts the servers of some databases on a network of their project.
func (d databaseSeam) Attach(ctx context.Context, network string, refs []model.Ref) error {
	done := map[*platformdb.Manager]bool{}
	for _, ref := range refs {
		m := d.of(ref)
		if done[m] {
			continue
		}
		done[m] = true
		if err := m.Attach(ctx, network); err != nil {
			return err
		}
	}
	return nil
}

// Rehearse copies a database for a migration to be tried on.
func (d databaseSeam) Rehearse(ctx context.Context, ref model.Ref, out func(string)) (string, func() error, error) {
	return d.dbs.Rehearse(ctx, ref, out)
}

// Ensure creates the role and the database of a managed database service.
func (d databaseSeam) Ensure(ctx context.Context, ref model.Ref) error {
	_, err := d.of(ref).Ensure(ctx, ref)
	return err
}

// Drop drops the database of a preview, and its role. It may not be declared any more: the server that made it knows it.
func (d databaseSeam) Drop(ctx context.Context, ref model.Ref) error {
	if d.mysql.Holds(ref) {
		return d.mysql.Drop(ctx, ref)
	}
	return d.pg.Drop(ctx, ref)
}

// jobEnv implements jobs.Env: what a step of a job sees is what a deployment of its service would give its container,
// minus the engine's own variables.
type jobEnv struct {
	cfg func() *model.Config
	sec *secrets.Store
	dbs databaseSeam
	// join is Engine.JoinNetworks.
	join func(ctx context.Context, in model.Instance) (string, []string, error)
}

func (e jobEnv) instance(ref model.Ref) (model.Instance, error) {
	for _, in := range e.cfg().Instances() {
		if in.Ref == ref {
			return in, nil
		}
	}
	return model.Instance{}, fmt.Errorf("no service %s runs on this server", ref)
}

// For returns the variables of the service: the plain ones, the declared secrets that have a value, and what its `uses`
// hand over, the last winning as in a deployment.
func (e jobEnv) For(_ context.Context, ref model.Ref) (map[string]string, error) {
	in, err := e.instance(ref)
	if err != nil {
		return nil, err
	}
	common := in.Service.Common()
	out := map[string]string{}
	if file := common.EnvFile; file != "" {
		pairs, err := readEnvFile(file)
		if err != nil {
			return nil, fmt.Errorf("read environment: %w", err)
		}
		for _, kv := range pairs {
			out[kv[0]] = kv[1]
		}
	}
	maps.Copy(out, common.Env)

	declared := slices.Clone(common.Secrets)
	slices.Sort(declared)
	eff, err := e.sec.Effective(ref, slices.Compact(declared), in.Env.Template)
	if err != nil {
		return nil, fmt.Errorf("read secrets: %w", err)
	}
	for name, v := range eff {
		out[name] = v.Reveal()
	}

	srv := e.cfg().Server
	for _, u := range slices.Concat(in.Env.Uses, common.Uses) {
		switch {
		case u.Connection != "":
			def := srv.Connections[u.Connection]
			if def == nil {
				return nil, fmt.Errorf("connection %s is not defined on this server", u.Connection)
			}
			stored, err := e.sec.Connection(u.Connection)
			if err != nil && !errors.Is(err, secrets.ErrNotFound) {
				return nil, err
			}
			nonSecret := def.Fields
			if def.Values != nil {
				nonSecret = def.Values
			}
			vars, err := secrets.Fields(u, nonSecret, stored)
			if err != nil {
				return nil, err
			}
			for name, v := range vars {
				out[name] = v.Reveal()
			}
		case u.Database != "":
			url, err := e.dbs.URL(model.Of(ref.Project, u.Database, ref.Env), in.Service.OnHostNetwork())
			if err != nil {
				return nil, fmt.Errorf("database %s: %w", u.Database, err)
			}
			address, err := model.DatabaseAddress(url)
			if err != nil {
				return nil, fmt.Errorf("database %s: %w", u.Database, err)
			}
			maps.Copy(out, u.Values(address))
		case u.Service != "":
			if s := in.Env.Services[u.Service]; s != nil {
				if ct, _ := s.Spec.(*model.Container); ct != nil {
					maps.Copy(out, u.Values(ct.Address(model.Of(ref.Project, u.Service, ref.Env).Base())))
				}
			}
		}
	}
	return out, nil
}

// Networks are those a service of the project that uses the same databases joins.
func (e jobEnv) Networks(ctx context.Context, ref model.Ref) (string, []string, error) {
	in, err := e.instance(ref)
	if err != nil {
		return "", nil, err
	}
	return e.join(ctx, in)
}

// Secret returns one secret of the project as the service would receive it, whether or not the service lists it.
func (e jobEnv) Secret(_ context.Context, ref model.Ref, name string) (string, error) {
	in, err := e.instance(ref)
	if err != nil {
		return "", err
	}
	eff, err := e.sec.Effective(ref, []string{name}, in.Env.Template)
	if err != nil {
		return "", fmt.Errorf("read secret %s: %w", name, err)
	}
	v, ok := eff[name]
	if !ok {
		return "", fmt.Errorf("secret %s has no value", name)
	}
	return v.Reveal(), nil
}

// readEnvFile reads a file of KEY=VALUE lines: blank lines and comments are skipped, an `export ` prefix and one pair of
// quotes around a value are removed.
func readEnvFile(path string) ([][2]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var out [][2]string
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for n := 1; sc.Scan(); n++ {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(strings.TrimPrefix(line, "export "), "=")
		k = strings.TrimSpace(k)
		if !ok || k == "" {
			return nil, fmt.Errorf("%s:%d: expected KEY=VALUE", path, n)
		}
		v = strings.TrimSpace(v)
		if len(v) >= 2 && (v[0] == '"' || v[0] == '\'') && v[len(v)-1] == v[0] {
			v = v[1 : len(v)-1]
		}
		out = append(out, [2]string{k, v})
	}
	return out, sc.Err()
}
