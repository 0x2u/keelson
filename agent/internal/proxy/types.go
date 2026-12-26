package proxy

import (
	"fmt"
	"net"
	"net/url"
	"slices"
	"strings"
)

// Defaults of the proxy and of the file sources.
const (
	// DefaultAdmin is where Caddy's admin API listens by default.
	DefaultAdmin = "http://127.0.0.1:2019"
	// DefaultIndex is the file served for a directory.
	DefaultIndex = "index.html"
	// ImmutableCacheControl is what immutable globs are answered with.
	ImmutableCacheControl = "public, max-age=31536000, immutable"
	// DownBody is what Caddy answers, with status 503, for a service that is stopped.
	DownBody = "This service is stopped."
)

// DefaultTryFiles are tried in order for a request path before answering 404.
var DefaultTryFiles = []string{"{path}", "{path}.html", "{path}/"}

// Platform is the proxy part of a server: where Caddy's admin API is and what is common to every host.
type Platform struct {
	// Admin is Caddy's admin API; DefaultAdmin when empty.
	Admin string
	// ACMEEmail is the contact address for the certificate authority.
	ACMEEmail string
	// TLS is "" for public certificates (ACME) or "internal" for Caddy's own local CA.
	TLS string
	// AccessLog is a file Caddy writes one JSON line to for every request (absolute path, as Caddy sees it); empty: none.
	AccessLog string
	// TrustedProxies are the ranges of the proxies in front of this Caddy, such as Cloudflare. Requests from them are
	// believed about the client address, and upstreams receive the real client in X-Forwarded-For.
	TrustedProxies []string
	// ClientIPHeader is the header a trusted proxy puts the client address in, such as CF-Connecting-IP.
	ClientIPHeader string
	// Certificates are served as they are, for the names they cover. A vhost can name the one it wants.
	Certificates []Certificate
}

// Certificate is a certificate and key, as files Caddy can read.
type Certificate struct {
	Name     string
	CertFile string
	KeyFile  string
}

// Desired is everything the proxy should serve: the agent owns the whole Caddy configuration.
type Desired struct {
	Platform Platform
	Vhosts   []Vhost
}

// Vhost answers for hosts, with ordered rules.
type Vhost struct {
	// ID identifies the vhost for the caller (a reference such as project/service@env); the proxy only reports it back.
	ID string
	// Hosts are host names; a leading "*." makes a wildcard. Exact hosts win over wildcards.
	Hosts []string
	// Headers are set on every response of the vhost, errors included.
	Headers map[string]string
	// Certificate names the entry of Platform.Certificates served for these hosts; empty: Caddy picks by name.
	Certificate string
	// Allow lists the IP addresses and CIDR ranges that may reach the vhost; everyone else gets 403. Empty: everyone.
	// The address is the client's: behind trusted proxies it is the one they report.
	Allow []string
	// Auth, when set, asks for a password; behind Allow, so a visitor passes both.
	Auth *Auth
	// Tuning adjusts the rules that are proxied.
	Tuning Tuning
	// Rules are tried in order and the first that matches answers; a request no rule matches gets 404.
	Rules []Rule
}

// Rule sends the requests under a path prefix to one handler.
type Rule struct {
	// PathPrefix matches the path itself and everything below it: "/api" matches /api and /api/users but not /apis. A
	// trailing "/" or "/*" is the same as none. Empty (or "/") is the default rule, which matches every path. The path
	// is not stripped: the handler receives it whole.
	PathPrefix string
	Handler    Handler
}

// Handler is what answers a rule: exactly one of Upstream, Files, Redirect, Proxy and Down.
type Handler interface {
	// check refuses a handler Caddy would reject or, worse, accept and serve as something else.
	check() error
}

// Upstream proxies to a service that runs here.
type Upstream struct {
	// Address is "host:port".
	Address string
	// More are the addresses of the other replicas of the service, which share its visitors with Address.
	More []string
	// Balance is how the visitors are shared between the replicas (model.BalanceLeastConn and the others).
	Balance string
	// Canary, when set, shares the visitors between Address (the version that has been serving) and a second one.
	Canary *Canary
	// Previous, when set, is "host:port" of the version that Address has just replaced and that still runs: it is asked
	// for the files of its pages that the new version does not have (see withPrevious).
	Previous string
}

// Canary is the new version of a service while a canary deployment is under way.
type Canary struct {
	// Upstream is "host:port" of the new version, More those of its other replicas.
	Upstream string
	More     []string
	// Percent is the share of visitors, from 1 to 99, that the new version receives.
	Percent int
	// Key makes the cookie of this step unique: a visitor is given a version by the weights of the step it arrives in and
	// keeps it until the step changes, and a cookie left by an earlier rollout never matches. The deployment id and the
	// step, such as "9f3a...-50".
	Key string
}

// Files serves directories. The first source that has the requested file answers; when none does, the last source
// answers, with its own not found page.
type Files struct {
	Sources []FileSource
}

// FileSource is one directory.
type FileSource struct {
	// Root is the directory, as Caddy sees it.
	Root string
	// Index is the file served for a directory; DefaultIndex when empty.
	Index string
	// NotFound is a file of Root served with status 404, when this source is the last one and nothing has the file.
	NotFound string
	// TryFiles are tried in order for the request path; DefaultTryFiles when empty. "{path}" stands for the path.
	TryFiles []string
	// Immutable are path globs answered with ImmutableCacheControl; DefaultImmutable when nil.
	Immutable []string
	// Older are the directories of the versions that served before, the latest first: they answer for the versioned files
	// Root no longer has (see olderRoutes). One that does not exist is skipped by Caddy.
	Older []string
}

// Redirect answers with a redirect. The target may use {uri}, {path}, {query} and {host}.
type Redirect struct {
	To string
	// Code is the status: 301 when zero.
	Code int
}

// Proxy proxies to a fixed address that is not a Keelson service: an http or https URL, host and port only. The Host
// header the visitor sent is kept.
type Proxy struct {
	URL string
}

// Down answers 503: the service is stopped on purpose, so no visitor is sent anywhere.
type Down struct{}

// matchesAll tells whether the rule is the default rule.
func (r Rule) matchesAll() bool { return pathBase(r.PathPrefix) == "" }

// pathBase is the prefix without its trailing "/" or "/*": "" for the default rule.
func pathBase(prefix string) string {
	prefix = strings.TrimSuffix(prefix, "*")
	return strings.TrimRight(prefix, "/")
}

func (s FileSource) index() string {
	if s.Index == "" {
		return DefaultIndex
	}
	return s.Index
}

func (s FileSource) tryFiles() []string {
	if len(s.TryFiles) == 0 {
		return DefaultTryFiles
	}
	return s.TryFiles
}

func (s FileSource) immutable() []string {
	if s.Immutable == nil {
		return DefaultImmutable
	}
	return s.Immutable
}

func (r Redirect) code() int {
	if r.Code == 0 {
		return 301
	}
	return r.Code
}

// proxyDial turns the URL of a Proxy handler into a dial address and whether the connection is TLS.
func proxyDial(raw string) (dial string, secure bool, err error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", false, err
	}
	port := u.Port()
	switch u.Scheme {
	case "http":
		if port == "" {
			port = "80"
		}
	case "https":
		secure = true
		if port == "" {
			port = "443"
		}
	default:
		return "", false, fmt.Errorf("%q is not an http or https URL", raw)
	}
	if u.Hostname() == "" {
		return "", false, fmt.Errorf("%q has no host", raw)
	}
	return net.JoinHostPort(u.Hostname(), port), secure, nil
}

// check refuses a description that cannot be turned into a configuration.
func (d Desired) check() error {
	var names []string
	for _, c := range d.Platform.Certificates {
		names = append(names, c.Name)
	}
	for i, v := range d.Vhosts {
		at := fmt.Sprintf("vhost %d (%s)", i, v.ID)
		if len(v.Hosts) == 0 {
			return fmt.Errorf("%s has no host", at)
		}
		if len(v.Rules) == 0 {
			return fmt.Errorf("%s has no rule", at)
		}
		if v.Certificate != "" && !slices.Contains(names, v.Certificate) {
			return fmt.Errorf("%s names the certificate %q, which the platform does not define", at, v.Certificate)
		}
		for j, r := range v.Rules {
			if r.Handler == nil {
				return fmt.Errorf("%s, rule %d has no handler", at, j)
			}
			if err := r.Handler.check(); err != nil {
				return fmt.Errorf("%s, rule %d: %w", at, j, err)
			}
		}
	}
	return nil
}

// addresses are the replicas, the first one first.
func (h Upstream) addresses() []string { return append([]string{h.Address}, h.More...) }

func (c Canary) addresses() []string { return append([]string{c.Upstream}, c.More...) }

func (h Upstream) check() error {
	if h.Address == "" {
		return fmt.Errorf("an upstream needs an address")
	}
	if c := h.Canary; c != nil && (c.Upstream == "" || c.Percent < 1 || c.Percent > 99) {
		return fmt.Errorf("a canary needs an upstream and a share from 1 to 99")
	}
	return nil
}

func (h Files) check() error {
	if len(h.Sources) == 0 {
		return fmt.Errorf("files need at least one source")
	}
	for _, s := range h.Sources {
		if s.Root == "" {
			return fmt.Errorf("a file source needs a root")
		}
	}
	return nil
}

func (h Redirect) check() error {
	if h.To == "" {
		return fmt.Errorf("a redirect needs its target")
	}
	return nil
}

func (h Proxy) check() error {
	_, _, err := proxyDial(h.URL)
	return err
}

func (Down) check() error { return nil }
