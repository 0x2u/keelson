package deploy

import (
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"unicode"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/secrets"
)

// The password protection of routes (access.basic_auth): the passwords are secrets of the project, read every time the
// proxy is described, so that a changed one is served at the next reconcile with no deployment. The proxy is given their
// hashes only.

// vhostID identifies the vhost of the i-th route of an environment.
func vhostID(project, env string, i int) string { return fmt.Sprintf("%s@%s#%d", project, env, i) }

// routeAuth is the password protection of every route that asks for one, by vhost. A protection that cannot be set up
// closes its route (see proxy.Auth.Closed): a missing password never leaves a route open.
func (e *Engine) routeAuth(groups []envGroup) map[string]*proxy.Auth {
	out := map[string]*proxy.Auth{}
	var logins []secrets.Login
	var ready []*proxy.Auth // those whose users wait for their hash, in the order of logins
	for _, g := range groups {
		for i, route := range g.env.Routes {
			if route.Access == nil || route.Access.BasicAuth == nil {
				continue
			}
			b := route.Access.BasicAuth
			a := &proxy.Auth{Realm: b.Realm, Except: b.Except, Forward: b.Forward}
			out[vhostID(g.project.Name, g.env.Name, i)] = a
			mine, err := e.logins(g, b)
			if err != nil {
				a.Closed = err.Error()
				continue
			}
			for _, l := range mine {
				a.Users = append(a.Users, proxy.Account{Name: l.User})
			}
			logins, ready = append(logins, mine...), append(ready, a)
		}
	}
	if e.o.Secrets == nil {
		return out
	}
	// Asked even with no login, so that the hashes of the routes that are gone are forgotten.
	hashes, err := e.o.Secrets.PasswordHashes(logins)
	said := ""
	if err != nil {
		said = err.Error()
		if said != e.px.hashFailure {
			e.log.Warn("could not keep the password hashes of the protected routes", "err", err)
		}
	}
	e.px.hashFailure = said
	next := 0
	for _, a := range ready {
		for i := range a.Users {
			if hashes == nil {
				a.Closed = "the passwords could not be hashed"
				break
			}
			a.Users[i].Hash = hashes[next+i]
		}
		next += len(a.Users)
	}
	return out
}

// logins are the users of a route with their passwords, sorted by name. The error says why one of them cannot be used:
// it names the secret, never its value.
func (e *Engine) logins(g envGroup, b *model.BasicAuth) ([]secrets.Login, error) {
	if e.o.Secrets == nil {
		return nil, errors.New("this agent has no secret store")
	}
	values, err := e.o.Secrets.ForEnv(g.project.Name, g.env.Name, slices.Collect(maps.Values(b.Users)), g.env.Template)
	if err != nil {
		return nil, fmt.Errorf("the secrets cannot be read: %w", err)
	}
	var out []secrets.Login
	for _, user := range slices.Sorted(maps.Keys(b.Users)) {
		name := b.Users[user]
		v, ok := values[name]
		password := v.Reveal()
		var why string
		switch {
		case !ok || password == "":
			why = "has no value"
		case len(password) > secrets.MaxPasswordBytes:
			why = fmt.Sprintf("is longer than the %d bytes a password may have", secrets.MaxPasswordBytes)
		case strings.ContainsFunc(password, unicode.IsControl):
			why = "holds a line break or another control character, which no browser can send"
		}
		if why != "" {
			return nil, fmt.Errorf("the secret %s of user %s %s", name, user, why)
		}
		out = append(out, secrets.Login{User: user, Password: v})
	}
	return out, nil
}

// tuningOf is the `proxy` block of a route as the driver wants it.
func tuningOf(p *model.RouteProxy) proxy.Tuning {
	var t proxy.Tuning
	if p == nil {
		return t
	}
	if p.DialTimeout != nil {
		t.DialTimeout = p.DialTimeout.Std()
	}
	if p.ReadTimeout != nil {
		t.ReadTimeout = p.ReadTimeout.Std()
	}
	if p.WriteTimeout != nil {
		t.WriteTimeout = p.WriteTimeout.Std()
	}
	switch p.FlushInterval {
	case "":
	case model.FlushImmediate:
		t.FlushInterval = -1
	default:
		t.FlushInterval, _ = model.ParseDuration(p.FlushInterval) // validated with the file
	}
	if p.MaxBody != nil {
		t.MaxBody = p.MaxBody.Bytes()
	}
	return t
}

// reportClosed says which routes are closed for want of a password, once per cause, and when they no longer are.
func (e *Engine) reportClosed(d proxy.Desired) {
	now := map[string]string{}
	for _, v := range d.Vhosts {
		if v.Auth == nil || v.Auth.Closed == "" {
			continue
		}
		now[v.ID] = v.Auth.Closed
		if e.px.closed[v.ID] != v.Auth.Closed {
			e.log.Warn("a route is closed: its password protection cannot be set up", "hosts", v.Hosts, "reason", v.Auth.Closed)
		}
	}
	for id := range e.px.closed {
		if _, ok := now[id]; !ok {
			e.log.Info("a route is no longer closed", "route", id)
		}
	}
	e.px.closed = now
}
