package proxy

import (
	"regexp"
	"slices"
	"strings"
	"time"
)

// ClosedBody is what Caddy answers, with status 503, for a route whose password protection cannot be set up.
const ClosedBody = "This route is closed: its password protection is not set up."

// Auth is the password protection of a vhost.
type Auth struct {
	// Realm is what the browser shows; Caddy's own when empty.
	Realm string
	// Users may pass, sorted by name.
	Users []Account
	// Except are path prefixes answered without a password (see openPaths).
	Except []string
	// Forward leaves the Authorization header on the request; it is removed otherwise.
	Forward bool
	// Closed says why nobody can be let in (a password without a value). Every request is then answered 503, the
	// excepted paths included. It is for the operator and is not part of the configuration.
	Closed string
}

// Account is a user and the bcrypt hash of its password.
type Account struct {
	Name, Hash string
}

// closed tells that the vhost must answer nobody: it says so, or there is nobody who could pass. A protection that
// could not be filled in never turns into an open route.
func (a *Auth) closed() bool { return a.Closed != "" || len(a.Users) == 0 }

// Tuning adjusts how requests are proxied. The zero value keeps Caddy's defaults.
type Tuning struct {
	DialTimeout, ReadTimeout, WriteTimeout time.Duration
	// FlushInterval is how often a buffered answer is sent on: negative for at once.
	FlushInterval time.Duration
	// MaxBody is the largest request body, in bytes.
	MaxBody int64
}

// apply sets the tuning on a reverse_proxy handler, keeping the transport it already has.
func (t Tuning) apply(rp map[string]any) {
	transport, _ := rp["transport"].(map[string]any)
	for _, d := range []struct {
		key string
		d   time.Duration
	}{{"dial_timeout", t.DialTimeout}, {"read_timeout", t.ReadTimeout}, {"write_timeout", t.WriteTimeout}} {
		if d.d <= 0 {
			continue
		}
		if transport == nil {
			transport = map[string]any{"protocol": "http"}
			rp["transport"] = transport
		}
		transport[d.key] = d.d.String()
	}
	switch {
	case t.FlushInterval < 0:
		rp["flush_interval"] = -1
	case t.FlushInterval > 0:
		rp["flush_interval"] = t.FlushInterval.String()
	}
}

// chain puts what must run before the reverse proxy in front of it.
func (t Tuning) chain(rp map[string]any) []any {
	t.apply(rp)
	if t.MaxBody <= 0 {
		return []any{rp}
	}
	return []any{map[string]any{"handler": "request_body", "max_size": t.MaxBody}, rp}
}

// closedRoute answers for a vhost that must let nobody in.
func closedRoute() map[string]any {
	return map[string]any{
		"handler":     "static_response",
		"status_code": 503,
		"body":        ClosedBody,
		"headers":     map[string]any{"Content-Type": []any{"text/plain; charset=utf-8"}},
	}
}

// authHandlers ask for the password, then remove it from the request: what answers the route has no use for it.
func authHandlers(a *Auth) []any {
	accounts := make([]any, len(a.Users))
	for i, u := range a.Users {
		accounts[i] = map[string]any{"username": u.Name, "password": u.Hash}
	}
	basic := map[string]any{
		"accounts": accounts,
		"hash":     map[string]any{"algorithm": "bcrypt"},
		// bcrypt is slow on purpose and every asset of a page carries the password: Caddy remembers what it checked.
		"hash_cache": map[string]any{},
	}
	if a.Realm != "" {
		basic["realm"] = a.Realm
	}
	guard := []any{map[string]any{"handler": "authentication", "providers": map[string]any{"http_basic": basic}}}
	if !a.Forward {
		guard = append(guard, dropAuthorization())
	}
	if len(a.Except) == 0 {
		return guard
	}
	open := map[string]any{"expression": openPaths(a.Except)}
	routes := []any{map[string]any{"match": []any{map[string]any{"not": []any{open}}}, "handle": guard}}
	if !a.Forward {
		// A browser that logged in sends the password on the open paths too. Another scheme (a webhook's token) is the
		// application's and passes.
		routes = append(routes, map[string]any{
			"match": []any{map[string]any{
				"expression":    open["expression"],
				"header_regexp": map[string]any{"Authorization": map[string]any{"pattern": `(?i)^\s*basic(\s|$)`}},
			}},
			"handle": []any{dropAuthorization()},
		})
	}
	return []any{subroute(routes...)}
}

func dropAuthorization() map[string]any {
	return map[string]any{"handler": "headers", "request": map[string]any{"delete": []any{"Authorization"}}}
}

// ambiguousPath is what a path may hold that an application could read as another path than the proxy did: empty and
// dot segments, backslashes, path parameters, and encoded dots, slashes, backslashes, percent signs, semicolons,
// control bytes and overlong forms.
const ambiguousPath = `^[^?]*(?://|\\|;|#|/\.\.?(?:[/?]|$)|%(?:2[5EeFf]|5[Cc]|3[Bb]|[01][0-9A-Fa-f]|[Cc][01]))`

// openPaths is the CEL expression of a request that needs no password: its path is one of the prefixes, or below one.
//
// It reads the request line exactly as the client sent it, which is what the upstream receives, and not the cleaned
// path Caddy routes by: "/admin/../healthz" cleans to "/healthz" while an application may well serve it as "/admin".
// So anything ambiguous asks for the password, as does another letter case. It is an expression and not a vars_regexp
// matcher, which would expand the {placeholders} a client writes in the path before matching it.
func openPaths(prefixes []string) string {
	return `{http.request.orig_uri}.matches(r"` + openPattern(prefixes) + `") && !{http.request.orig_uri}.matches(r"` + ambiguousPath + `")`
}

// openPattern matches a request line whose path starts with one of the prefixes, on a segment boundary.
func openPattern(prefixes []string) string {
	quoted := make([]string, len(prefixes))
	for i, p := range prefixes {
		quoted[i] = regexp.QuoteMeta(pathBase(p))
	}
	slices.Sort(quoted)
	return `^(?:` + strings.Join(slices.Compact(quoted), "|") + `)(?:[/?]|$)`
}
