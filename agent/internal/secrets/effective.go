package secrets

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"slices"
	"strconv"

	"github.com/0x2u/keelson/agent/internal/model"
)

// Effective resolves the secrets a deployment of ref hands to its container: for each name of declared that has a value,
// the value of the most precise scope that holds it, server, then project, env, service, and for an environment
// generated from a template the template's preview scope last. The value says which scope won and when it changed.
//
// An environment generated from a template (template is its name, "" for any other) inherits nothing from the
// environment it was copied from: the scopes read are those of its own reference, which are empty unless someone wrote
// them, and the template's. A name the engine owns (see Reserve) is left out even when a file holds it, so that a name
// reserved after it was stored does not override the engine's value.
//
// declared are the names the service receives (its `secrets:`); a name that has no value is absent from the result.
// The scopes are read one after the other: a change made meanwhile applies to the next deployment as a whole.
func (s *Store) Effective(ref model.Ref, declared []string, template string) (map[string]Value, error) {
	if !ref.Valid() {
		return nil, ErrBadName
	}
	scopes := []Scope{ServerScope(), ProjectScope(ref.Project), EnvScope(ref.Project, ref.Env), ServiceScope(ref)}
	return s.resolve(scopes, ref.Project, declared, template)
}

// ForEnv is Effective for what belongs to an environment and to no service, such as the password of a route: the same
// scopes without the service's.
func (s *Store) ForEnv(project, env string, names []string, template string) (map[string]Value, error) {
	return s.resolve([]Scope{ServerScope(), ProjectScope(project), EnvScope(project, env)}, project, names, template)
}

// resolve reads scopes from the weakest to the strongest, the template's preview scope last.
func (s *Store) resolve(scopes []Scope, project string, declared []string, template string) (map[string]Value, error) {
	if template != "" {
		scopes = append(scopes, PreviewScope(project, template))
	}
	out := map[string]Value{}
	for _, sc := range scopes {
		vals, err := s.Values(sc)
		if err != nil {
			return nil, err
		}
		for _, n := range declared {
			if v, ok := vals[n]; ok && s.ReservedReason(n) == "" {
				out[n] = v
			}
		}
	}
	return out, nil
}

// ForStep returns the part of effective a step receives: only the names its `secrets:` lists.
func ForStep(effective map[string]Value, stepSecrets []string) map[string]Value {
	out := make(map[string]Value, len(stepSecrets))
	for _, n := range stepSecrets {
		if v, ok := effective[n]; ok {
			out[n] = v
		}
	}
	return out
}

// InputsHash is a stable hash of the inputs a deployment of ref was given: the names of its secrets with the scope that
// won and when each changed, and the fingerprint of each connection it uses. It does not depend on any value, so it can
// be recorded and shown; the engine compares it with the hash of the inputs now to say a service is stale. A connection
// that does not exist counts as absent, so that creating it changes the hash. connections are names, "telegram/ops".
func (s *Store) InputsHash(ref model.Ref, effective map[string]Value, connections []string) (string, error) {
	h := sha256.New()
	frame(h, "ref", ref.String())
	names := make([]string, 0, len(effective))
	for n := range effective {
		names = append(names, n)
	}
	slices.Sort(names)
	for _, n := range names {
		v := effective[n]
		frame(h, "secret", n, v.scope.String(), strconv.FormatInt(v.updated.UnixNano(), 10))
	}
	conns := slices.Clone(connections)
	slices.Sort(conns)
	for _, c := range slices.Compact(conns) {
		fp, err := s.Fingerprint(c)
		if errors.Is(err, ErrNotFound) {
			fp, err = "absent", nil
		}
		if err != nil {
			return "", fmt.Errorf("fingerprint of %s: %w", c, err)
		}
		frame(h, "connection", c, fp)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// frame writes parts to h so that two different lists of parts never write the same bytes.
func frame(h hash.Hash, parts ...string) {
	for _, p := range parts {
		_, _ = h.Write([]byte(strconv.Itoa(len(p)) + ":" + p))
	}
	_, _ = h.Write([]byte{'\n'})
}
