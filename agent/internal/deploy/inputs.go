package deploy

import (
	"bufio"
	"errors"
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/secrets"
)

// BlockedError says a deployment cannot run because something it depends on is missing on this server: a connection
// it uses is not defined or has no secret, a database is not provisioned. The deployment ends blocked, and nothing else
// is affected.
type BlockedError struct{ Reason string }

func (e *BlockedError) Error() string { return e.Reason }

// uses are the connections and databases a service uses: its own and those of its environment (which holds the
// project's).
func uses(in Instance) []model.Use { return slices.Concat(in.Env.Uses, in.Common().Uses) }

// usedConnections lists the connections a service uses.
func usedConnections(in Instance) []string {
	var out []string
	for _, u := range uses(in) {
		if u.Connection != "" && !slices.Contains(out, u.Connection) {
			out = append(out, u.Connection)
		}
	}
	slices.Sort(out)
	return out
}

// declaredSecrets lists the secret names a service receives: those its `secrets:` lists.
func declaredSecrets(in Instance) []string {
	out := slices.Clone(in.Common().Secrets)
	slices.Sort(out)
	return slices.Compact(out)
}

// resolveInputs reads everything a deployment of the instance is given. With withUsed unset the variables of the
// connections and databases are not built (a database URL asks another service): that is enough for the hash.
func (e *Engine) resolveInputs(in Instance, withUsed bool) (Inputs, error) {
	if e.o.Secrets == nil {
		return Inputs{}, errors.New("this agent has no secret store")
	}
	var out Inputs
	plain := map[string]string{}
	if file := in.Common().EnvFile; file != "" {
		pairs, err := readEnvFile(file)
		if err != nil {
			return out, fmt.Errorf("read environment: %w", err)
		}
		for _, kv := range pairs {
			plain[kv[0]] = kv[1]
		}
	}
	maps.Copy(plain, in.Common().Env)
	out.Plain = plain

	eff, err := e.o.Secrets.Effective(in.Ref, declaredSecrets(in), in.Template())
	if err != nil {
		return out, fmt.Errorf("read secrets: %w", err)
	}
	out.Secrets = eff
	out.Connections = usedConnections(in)
	if withUsed {
		if out.Used, err = e.used(in); err != nil {
			return out, err
		}
	}
	if out.Hash, err = e.o.Secrets.InputsHash(in.Ref, eff, out.Connections); err != nil {
		return out, err
	}
	return out, nil
}

// used builds the variables of the connections and databases a service uses. A connection that is not defined on this
// server, or has no secret, or a database that cannot give its URL, blocks the deployment.
func (e *Engine) used(in Instance) (map[string]secrets.Value, error) {
	out := map[string]secrets.Value{}
	srv := e.config().Server
	for _, u := range uses(in) {
		var vars map[string]secrets.Value
		switch {
		case u.Connection != "":
			def := srv.Connections[u.Connection]
			if def == nil {
				return nil, &BlockedError{Reason: fmt.Sprintf("connection %s is not defined on this server", u.Connection)}
			}
			stored, err := e.o.Secrets.Connection(u.Connection)
			if err != nil && !errors.Is(err, secrets.ErrNotFound) {
				return nil, err
			}
			nonSecret := def.Fields
			if def.Values != nil {
				nonSecret = def.Values
			}
			if vars, err = secrets.Fields(u, nonSecret, stored); err != nil {
				return nil, &BlockedError{Reason: err.Error()}
			}
		case u.Database != "":
			if e.o.Databases == nil {
				return nil, &BlockedError{Reason: fmt.Sprintf("database %s: this agent has no database service", u.Database)}
			}
			url, err := e.o.Databases.URL(model.Of(in.Ref.Project, u.Database, in.Ref.Env), in.Service.OnHostNetwork())
			if err != nil {
				return nil, &BlockedError{Reason: fmt.Sprintf("database %s: %v", u.Database, err)}
			}
			address, err := model.DatabaseAddress(url)
			if err != nil {
				return nil, &BlockedError{Reason: fmt.Sprintf("database %s: %v", u.Database, err)}
			}
			vars = e.values(u, address)
		case u.Service != "":
			var ct *model.Container
			if s := in.Env.Services[u.Service]; s != nil {
				ct, _ = s.Spec.(*model.Container)
			}
			if ct == nil {
				return nil, &BlockedError{Reason: fmt.Sprintf("service %s has no address in %s", u.Service, in.Ref.Env)}
			}
			address := ct.Address(model.Of(in.Ref.Project, u.Service, in.Ref.Env).Base())
			vars = e.values(u, address)
		}
		maps.Copy(out, vars)
	}
	return out, nil
}

// values are the variables a use of a service or of a database sets.
func (e *Engine) values(u model.Use, address map[string]string) map[string]secrets.Value {
	out := map[string]secrets.Value{}
	for name, v := range u.Values(address) {
		out[name] = secrets.NewValue(v, secrets.Scope{}, e.now())
	}
	return out
}

// Environ is the environment of the container of the service: the file's variables, then the secrets, then the
// variables of what it uses, sorted by name. extra are set last, and win (the port the agent chooses).
func (in Inputs) Environ(extra ...string) []string {
	merged := map[string]string{}
	maps.Copy(merged, in.Plain)
	for n, v := range in.Secrets {
		merged[n] = v.Reveal()
	}
	for n, v := range in.Used {
		merged[n] = v.Reveal()
	}
	out := make([]string, 0, len(merged)+len(extra))
	for _, n := range slices.Sorted(maps.Keys(merged)) {
		out = append(out, n+"="+merged[n])
	}
	for _, kv := range extra {
		out = withEnv(out, kv)
	}
	return out
}

// withEnv sets a KEY=VALUE entry, replacing any earlier entry for the same key.
func withEnv(env []string, kv string) []string {
	key, _, _ := strings.Cut(kv, "=")
	out := make([]string, 0, len(env)+1)
	for _, e := range env {
		if !strings.HasPrefix(e, key+"=") {
			out = append(out, e)
		}
	}
	return append(out, kv)
}

// stepEnv is what one step sees: the plain variables of the service, the variables of what it uses when the step runs
// around the activation (a migration needs the database URL), and only the secrets the step lists.
func (in Inputs) stepEnv(st model.Step, withUsed bool) map[string]string {
	out := maps.Clone(in.Plain)
	if out == nil {
		out = map[string]string{}
	}
	if withUsed {
		for n, v := range in.Used {
			out[n] = v.Reveal()
		}
	}
	for n, v := range secrets.ForStep(in.Secrets, st.Secrets) {
		out[n] = v.Reveal()
	}
	return out
}

// readEnvFile reads a dotenv file: KEY=VALUE lines, # comments, an optional "export " prefix, matching quotes around the
// value. There is no interpolation. An error never holds a value.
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
