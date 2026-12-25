package proxy

import (
	"sort"
	"strconv"
	"strings"

	"github.com/0x2u/keelson/agent/internal/model"
)

// sortedVhosts returns the vhosts in the order their routes are tried. Caddy takes the first route that matches, so a
// wildcard must come after every exact host it covers (and a narrower wildcard before a wider one); otherwise the
// order is by first host, and hosts are unique, so no two routes can match the same request.
func sortedVhosts(in []Vhost) []Vhost {
	out := append([]Vhost(nil), in...)
	sort.SliceStable(out, func(i, j int) bool {
		wi, li := wildcard(out[i])
		wj, lj := wildcard(out[j])
		switch {
		case wi != wj:
			return !wi
		case li != lj:
			return li > lj
		case firstHost(out[i]) != firstHost(out[j]):
			return firstHost(out[i]) < firstHost(out[j])
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// wildcard tells whether a vhost has a wildcard host, and how many labels the narrowest has.
func wildcard(v Vhost) (bool, int) {
	found, labels := false, 0
	for _, h := range v.Hosts {
		if strings.HasPrefix(h, "*") {
			found = true
			labels = max(labels, strings.Count(h, "."))
		}
	}
	return found, labels
}

// vhostRoutes is the "routes" array of the keelson server: one terminal route per vhost.
func vhostRoutes(p Platform, vhosts []Vhost) []any {
	out := make([]any, 0, len(vhosts))
	for _, v := range vhosts {
		handle := []any{}
		if len(v.Headers) > 0 {
			handle = append(handle, responseHeaders(v.Headers))
		}
		if len(v.Allow) > 0 {
			handle = append(handle, allowOnly(v.Allow))
		}
		switch {
		case v.Auth == nil:
			handle = append(handle, ruleHandlers(p, v.Tuning, v.Rules)...)
		case v.Auth.closed():
			handle = append(handle, closedRoute())
		default:
			handle = append(append(handle, authHandlers(v.Auth)...), ruleHandlers(p, v.Tuning, v.Rules)...)
		}
		out = append(out, hostRoute(v.Hosts, handle...))
	}
	return out
}

// hostRoute is a terminal route for hosts.
func hostRoute(hosts []string, handle ...any) map[string]any {
	return map[string]any{
		"match":    []any{map[string]any{"host": hosts}},
		"handle":   handle,
		"terminal": true,
	}
}

// subroute is a handler that holds routes of its own.
func subroute(routes ...any) map[string]any {
	return map[string]any{"handler": "subroute", "routes": routes}
}

// responseHeaders sets headers on every response. They are deferred: Caddy sets them when the response is written, after
// the later handler (a reverse proxy copying the upstream's headers, a file server), so a route's value replaces the app's
// instead of going out next to it.
func responseHeaders(h map[string]string) map[string]any {
	return headerSet(h, true)
}

// headerSet is the headers handler: deferred (set when the response is written) or at once.
func headerSet(h map[string]string, deferred bool) map[string]any {
	set := make(map[string]any, len(h))
	for k, v := range h {
		set[k] = []any{v}
	}
	response := map[string]any{"set": set}
	if deferred {
		response["deferred"] = true
	}
	return map[string]any{"handler": "headers", "response": response}
}

// allowOnly answers 403 to a client outside the ranges and lets the others through. The client is the one Caddy worked
// out: behind trusted proxies it is the address they report, not theirs.
func allowOnly(ranges []string) map[string]any {
	return subroute(map[string]any{
		"match": []any{map[string]any{"not": []any{map[string]any{"client_ip": map[string]any{"ranges": ranges}}}}},
		"handle": []any{map[string]any{
			"handler":     "static_response",
			"status_code": 403,
			"body":        "Forbidden",
			"headers":     map[string]any{"Content-Type": []any{"text/plain; charset=utf-8"}},
		}},
		"terminal": true,
	})
}

// ruleHandlers are the handlers that answer for the rules. A lone default rule is its handler as it is; otherwise a
// subroute tries the rules in order, and answers 404 when none matches.
func ruleHandlers(p Platform, t Tuning, rules []Rule) []any {
	if len(rules) == 1 && rules[0].matchesAll() {
		return handlers(p, t, rules[0].Handler)
	}
	routes := make([]any, 0, len(rules)+1)
	hasDefault := false
	for _, r := range rules {
		route := map[string]any{"handle": handlers(p, t, r.Handler), "terminal": true}
		if r.matchesAll() {
			hasDefault = true
		} else {
			route["match"] = []any{map[string]any{"path": pathMatcher(r.PathPrefix)}}
		}
		routes = append(routes, route)
		if hasDefault {
			break // nothing after the default rule can be reached
		}
	}
	if !hasDefault {
		routes = append(routes, map[string]any{"handle": []any{map[string]any{"handler": "error", "status_code": 404}}})
	}
	return []any{subroute(routes...)}
}

// pathMatcher matches a path prefix: the path itself and everything below it.
func pathMatcher(prefix string) []any {
	base := pathBase(prefix)
	return []any{base, base + "/*"}
}

// handlers is the handler chain of one rule.
func handlers(p Platform, t Tuning, h Handler) []any {
	switch h := h.(type) {
	case Upstream:
		if h.Previous != "" {
			return withPrevious(p, t, h)
		}
		return t.chain(upstreamProxy(p, h))
	case Proxy:
		dial, secure, _ := proxyDial(h.URL) // checked
		rp := reverseProxy(p, dial)
		if secure {
			rp["transport"] = map[string]any{"protocol": "http", "tls": map[string]any{}}
		}
		return t.chain(rp)
	case Down:
		return []any{map[string]any{
			"handler":     "static_response",
			"status_code": 503,
			"body":        DownBody,
			"headers":     map[string]any{"Content-Type": []any{"text/plain; charset=utf-8"}},
		}}
	case Redirect:
		return []any{map[string]any{
			"handler":     "static_response",
			"status_code": h.code(),
			"headers":     map[string]any{"Location": []any{redirectTarget(h.To)}},
		}}
	case Files:
		return []any{filesHandler(h)}
	}
	return nil
}

var redirectReplacer = strings.NewReplacer(
	"{uri}", "{http.request.uri}",
	"{path}", "{http.request.uri.path}",
	"{query}", "{http.request.uri.query}",
	"{host}", "{http.request.host}",
)

// redirectTarget turns the short placeholders of a redirect into Caddy's.
func redirectTarget(to string) string { return redirectReplacer.Replace(to) }

// filesHandler serves the sources in order, as one subroute so the rule is a single handler. Each source has a file
// matcher over its root and its try_files and, when the file is there, a route that rewrites to the file found and
// serves it from that root. The file server alone cannot chain two roots: it answers for the root it has. When no
// source has the file, the last one answers (404, or its directory handling).
//
// With several sources a request for a directory ("/docs/") is first offered to each source's index file. The file
// matcher takes a directory that exists as a hit, so a source that has the directory but no index would answer 404
// for one that has the index.
//
// What comes first is for every answer: the files are compressed, and a browser asks again before it shows one it has
// kept, unless it is immutable.
func filesHandler(f Files) map[string]any {
	routes := []any{map[string]any{"handle": []any{
		headerSet(map[string]string{"Cache-Control": RevalidateCacheControl}, false), compress(),
	}}}
	routes = append(routes, olderRoutes(f.Sources)...)
	if len(f.Sources) > 1 {
		for _, s := range f.Sources {
			routes = append(routes, map[string]any{
				"match": []any{map[string]any{
					"path": []any{"*/"},
					"file": map[string]any{
						"root":       s.Root,
						"try_files":  []any{"{http.request.uri.path}" + s.index()},
						"try_policy": "first_exist",
					},
				}},
				"handle":   []any{map[string]any{"handler": "rewrite", "uri": "{http.matchers.file.relative}"}, fileServer(s)},
				"terminal": true,
			})
		}
	}
	for _, s := range f.Sources {
		file := map[string]any{
			"root":       s.Root,
			"try_files":  tryFiles(s.tryFiles()),
			"try_policy": "first_exist",
		}
		if globs := s.immutable(); len(globs) > 0 {
			// Not terminal: the route that serves the file follows. Only the file itself is immutable: a site that answers an
			// unknown path with its index would otherwise have browsers keep that page for a year under the path of a script.
			routes = append(routes, map[string]any{
				"match":  []any{map[string]any{"file": literalFile(s.Root), "path": globs}},
				"handle": []any{responseHeaders(map[string]string{"Cache-Control": ImmutableCacheControl})},
			})
		}
		routes = append(routes, map[string]any{
			"match": []any{map[string]any{"file": file}},
			"handle": []any{
				map[string]any{"handler": "rewrite", "uri": "{http.matchers.file.relative}"},
				fileServer(s),
			},
			"terminal": true,
		})
	}
	last := f.Sources[len(f.Sources)-1]
	routes = append(routes, map[string]any{"handle": []any{fileServer(last)}})
	return subroute(routes...)
}

func fileServer(s FileSource) map[string]any {
	return map[string]any{"handler": "file_server", "root": s.Root, "index_names": []any{s.index()}}
}

func tryFiles(in []string) []any {
	out := make([]any, len(in))
	for i, t := range in {
		out[i] = strings.ReplaceAll(t, "{path}", "{http.request.uri.path}")
	}
	return out
}

// streamCloseDelay is how long a WebSocket (any upgraded connection) opened under a replaced configuration may go on.
// Every change of any route replaces the whole configuration, and Caddy's default closes them all at once: the deployment
// of one service would cut the live connections of every other. The connections to a container that goes away end with it.
const streamCloseDelay = "24h"

// While nothing listens at the address of a service, its requests wait for it, retryFor at most, instead of failing: a
// container that restarts, or one replaced in place, comes back within seconds. Caddy sends again only what cannot have
// been handled: a request that found no connection, or a GET.
const (
	retryFor   = "10s"
	retryEvery = "250ms"
)

// reverseProxy sends the request to dial. Behind trusted proxies, X-Forwarded-For is set to the client address
// Caddy worked out, whatever the request carried: an untrusted client cannot choose what the upstream sees.
func reverseProxy(p Platform, dial string) map[string]any {
	h := map[string]any{
		"handler":            "reverse_proxy",
		"stream_close_delay": streamCloseDelay,
		"upstreams":          []any{map[string]any{"dial": dial}},
	}
	if len(p.TrustedProxies) > 0 {
		h["headers"] = map[string]any{"request": map[string]any{"set": map[string]any{"X-Forwarded-For": []any{"{http.vars.client_ip}"}}}}
	}
	return h
}

// canaryCookie names the cookie that keeps a browser on the version it was given.
const canaryCookie = "keelson_canary"

// replicaCookie names the cookie that keeps a browser on the replica it was given (run.balance: sticky).
const replicaCookie = "keelson_replica"

// A replica that refuses a connection or breaks it is left out for restAfterFailure, and its requests go to the others:
// the agent, which looks at every replica, only does so every few seconds. It is less than retryFor, so that a request
// that finds every replica resting still waits for one.
const restAfterFailure = "3s"

// upstreamProxy is the reverse proxy of a service: its replicas, or, during a canary, those of both versions. The visitors
// who carry the cookie stay where it points; a visitor without one is given a version by the weights, and Caddy sets the
// cookie. All are Caddy's own selection policies.
func upstreamProxy(p Platform, u Upstream) map[string]any {
	h := reverseProxy(p, u.Address)
	balancing := map[string]any{"try_duration": retryFor, "try_interval": retryEvery}
	h["load_balancing"] = balancing
	if len(u.More) > 0 || u.Canary != nil && len(u.Canary.More) > 0 {
		h["health_checks"] = map[string]any{"passive": map[string]any{"fail_duration": restAfterFailure, "max_fails": 1}}
	}
	if u.Canary == nil {
		if len(u.More) > 0 {
			upstreams := []any{}
			for _, a := range u.addresses() {
				upstreams = append(upstreams, map[string]any{"dial": a})
			}
			h["upstreams"] = upstreams
			balancing["selection_policy"] = balancePolicy(u.Balance)
		}
		return h
	}
	upstreams, weights := canaryPool(u.addresses(), u.Canary.addresses(), u.Canary.Percent)
	h["upstreams"] = upstreams
	balancing["selection_policy"] = map[string]any{
		"policy": "cookie",
		"name":   canaryCookie,
		"secret": u.Canary.Key,
		"fallback": map[string]any{
			"policy":  "weighted_round_robin",
			"weights": weights,
		},
	}
	return h
}

// balancePolicy is how Caddy picks a replica.
func balancePolicy(balance string) map[string]any {
	least := map[string]any{"policy": "least_conn"}
	switch balance {
	case model.BalanceRoundRobin:
		return map[string]any{"policy": "round_robin"}
	case model.BalanceSticky:
		return map[string]any{"policy": "cookie", "name": replicaCookie, "fallback": least}
	}
	return least
}

// canaryPool lists the upstreams, and their weights, that share the visitors between the serving version and the new
// one. Caddy's weighted round robin walks a cycle of 100 draws in the order of the list: with [stable 90, canary 10] the
// first 90 visitors of every cycle go to the stable version and the next 10 to the new one, so a site with fifty visitors
// per step would never show the new version to any. The 100 draws are spread instead, the new version taking every draw
// that brings the running share over a whole number of percent (10%: nine stable, one new, ten times; 33%: a new one
// every third draw or so), then runs of the same version are listed once with their length as weight. A version listed
// several times is one upstream to Caddy: the cookie of a visitor points at its address, whichever entry it was drawn from.
// The draws of a version go to its replicas in turn, over as many cycles as it takes for each to have had the same number.
func canaryPool(stable, canary []string, percent int) (upstreams, weights []any) {
	last := ""
	drawn := [2]int{}
	for i := range 100 * cycles(100-percent, len(stable), percent, len(canary)) {
		from, k := stable, 0
		if (i+1)*percent/100 > i*percent/100 {
			from, k = canary, 1
		}
		dial := from[drawn[k]%len(from)]
		drawn[k]++
		if dial == last {
			weights[len(weights)-1] = weights[len(weights)-1].(int) + 1
			continue
		}
		upstreams = append(upstreams, map[string]any{"dial": dial})
		weights = append(weights, 1)
		last = dial
	}
	return upstreams, weights
}

// cycles is how many cycles of 100 draws share the draws of both versions evenly between their replicas, up to a bound:
// beyond it the last replicas get one draw less than the others.
func cycles(stable, stables, canary, canaries int) int {
	const most = 5
	for n := 1; n < most; n++ {
		if stable*n%stables == 0 && canary*n%canaries == 0 {
			return n
		}
	}
	return most
}

// errorRoutes are what answers an error (a file that is not there, an upstream that does not answer) before Caddy's own plain
// answer: first the headers of the vhost, since a handler that fails returns its error instead of writing a response, and
// the deferred headers of the route never run; then the not found page of the file rules that have one, in the order of the
// vhosts and of their rules. Caddy keeps the status of the error (404) when the error route answers with a file.
func errorRoutes(vhosts []Vhost) []any {
	out := []any{}
	for _, v := range vhosts {
		if len(v.Headers) > 0 {
			// Not terminal: the not found page of the same vhost, if there is one, follows.
			out = append(out, map[string]any{
				"match":  []any{map[string]any{"host": v.Hosts}},
				"handle": []any{headerSet(v.Headers, false)},
			})
		}
		for _, r := range v.Rules {
			if f, ok := r.Handler.(Files); ok {
				if last := f.Sources[len(f.Sources)-1]; last.NotFound != "" {
					out = append(out, notFoundRoute(v, r, last))
				}
			}
			if r.matchesAll() {
				break // nothing after the default rule can be reached
			}
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func notFoundRoute(v Vhost, r Rule, last FileSource) map[string]any {
	match := map[string]any{
		"host":       v.Hosts,
		"expression": "{http.error.status_code} == " + strconv.Itoa(404),
	}
	if !r.matchesAll() {
		match["path"] = pathMatcher(r.PathPrefix)
	}
	handle := []any{}
	if len(v.Headers) > 0 {
		handle = append(handle, responseHeaders(v.Headers))
	}
	handle = append(handle,
		map[string]any{"handler": "rewrite", "uri": "/" + last.NotFound},
		fileServer(last),
	)
	return map[string]any{"match": []any{match}, "handle": handle, "terminal": true}
}

// firstHost is the host a vhost sorts by; "" for a vhost without hosts, which check refuses.
func firstHost(v Vhost) string {
	if len(v.Hosts) == 0 {
		return ""
	}
	return v.Hosts[0]
}
