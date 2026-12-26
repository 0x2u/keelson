// Package proxy drives a Caddy instance through its admin API. The agent owns
// the whole Caddy configuration: every change is a full, atomic replacement
// generated from a neutral description of the vhosts to serve (Desired).
package proxy

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Driver is what the engine needs from a proxy.
type Driver interface {
	// Apply replaces the proxy's configuration with one serving d.
	Apply(ctx context.Context, d Desired) error
	// Inspect shows what Apply would load next to what the proxy serves now. Nothing is applied.
	Inspect(ctx context.Context, d Desired) Inspection
	// Drifted tells whether the proxy answers and serves something other than what Apply would load for d. False when
	// it cannot be read.
	Drifted(ctx context.Context, d Desired) bool
}

// Caddy applies a Desired to a Caddy admin API.
type Caddy struct {
	hc *http.Client
}

var _ Driver = (*Caddy)(nil)

// New returns a driver for Caddy. The admin API is the one the Desired it is given names.
func New() *Caddy {
	return &Caddy{hc: &http.Client{Timeout: 15 * time.Second}}
}

// admin is the base URL of the admin API of p, without a trailing slash.
func (p Platform) admin() string {
	if p.Admin == "" {
		return DefaultAdmin
	}
	return strings.TrimRight(p.Admin, "/")
}

// Apply replaces Caddy's configuration with one serving d. Caddy loads it atomically and drains in-flight requests,
// so switching an upstream drops no connection.
func (c *Caddy) Apply(ctx context.Context, d Desired) error {
	cfg, err := BuildConfig(d)
	if err != nil {
		return err
	}
	body, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, d.Platform.admin()+"/load", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.hc.Do(req)
	if err != nil {
		return fmt.Errorf("caddy admin API: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("caddy rejected the configuration: status %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return nil
}

// BuildConfig returns the Caddy JSON configuration for d. Everything is sorted so equal inputs give byte-identical
// output; d is not modified.
func BuildConfig(d Desired) (map[string]any, error) {
	if err := d.check(); err != nil {
		return nil, err
	}
	return buildConfig(d), nil
}

// buildConfig is BuildConfig for a checked description.
func buildConfig(d Desired) map[string]any {
	p := d.Platform
	server := caddyServer(d)
	// Without "listen" a JSON-configured server binds nothing. Listening on :443 also makes Caddy add its automatic :80
	// redirect.
	server["listen"] = []any{":443"}

	// A reload (each switch of a blue/green deployment is one) lets the connections of the configuration it replaces finish
	// for gracePeriod, then closes them: without it an old instance of the server lives as long as a stream it holds.
	apps := map[string]any{"http": map[string]any{"grace_period": gracePeriod, "servers": map[string]any{serverName: server}}}

	// Without an issuer Caddy uses its defaults (public ACME CA, no contact).
	var issuer map[string]any
	switch {
	case p.TLS == "internal":
		issuer = map[string]any{"module": "internal"}
	case p.ACMEEmail != "":
		issuer = map[string]any{"module": "acme", "email": p.ACMEEmail}
	}
	tls := map[string]any{}
	if issuer != nil {
		tls["automation"] = map[string]any{"policies": []any{map[string]any{"issuers": []any{issuer}}}}
	}
	if len(p.Certificates) > 0 {
		files := make([]any, len(p.Certificates))
		for i, c := range p.Certificates {
			f := map[string]any{"certificate": c.CertFile, "key": c.KeyFile}
			if c.Name != "" {
				// The tag is how a vhost picks this certificate (see certificatePolicies).
				f["tags"] = []any{c.Name}
			}
			files[i] = f
		}
		tls["certificates"] = map[string]any{"load_files": files}
	}
	if len(tls) > 0 {
		apps["tls"] = tls
	}
	out := map[string]any{"apps": apps}
	// The agent reads the live configuration from the admin API every few seconds to find a drift: Caddy logs each of those
	// requests, thousands a day, in its own output (the container's log). They say nothing, so the default logger leaves them.
	logs := map[string]any{"default": map[string]any{"exclude": []any{"admin.api"}}}
	if p.AccessLog != "" {
		// The logger the server names below: its name decides where its entries go. Caddy's default logger takes whatever no
		// other one claims, so the access entries are excluded from it too: otherwise every request is also written to Caddy's
		// own output.
		logs["default"] = map[string]any{"exclude": []any{"admin.api", "http.log.access." + accessLogger}}
		logs[accessLogger] = map[string]any{
			// The agent, which is not root, reads the file for the traffic of the services: Caddy's 0600 would keep it out.
			// The directory is what keeps the others out (see docs/reference/proxy.md).
			"writer":  map[string]any{"output": "file", "filename": p.AccessLog, "mode": "0644"},
			"encoder": map[string]any{"format": "json"},
			"include": []any{"http.log.access." + accessLogger},
		}
	}
	out["logging"] = map[string]any{"logs": logs}
	return out
}

// gracePeriod is how long the requests of a replaced configuration may go on, those to every other site included: long
// enough for a large download or an event stream, short enough that the instances a day of deployments replaces do not
// pile up. WebSockets are not requests any more: see streamCloseDelay.
const gracePeriod = "1h"

// serverName is the Caddy HTTP server the agent owns.
const serverName = "keelson"

// accessLogger is the name of the access logger (and so of the entries' destination) when the platform has an access log.
const accessLogger = "access"

// serverKeys are the keys of the server the agent generates and compares.
var serverKeys = []string{"routes", "trusted_proxies", "client_ip_headers", "errors", "logs", "tls_connection_policies", "automatic_https"}

// caddyServer is the server without its listeners: the routes, the trusted proxies, the error routes and what binds a
// certificate to its hosts. It is what the agent compares with the live server.
func caddyServer(d Desired) map[string]any {
	p := d.Platform
	vhosts := sortedVhosts(d.Vhosts)
	server := map[string]any{"routes": vhostRoutes(p, vhosts)}
	if len(p.TrustedProxies) > 0 {
		server["trusted_proxies"] = map[string]any{"source": "static", "ranges": p.TrustedProxies}
		if p.ClientIPHeader != "" {
			server["client_ip_headers"] = []any{p.ClientIPHeader}
		}
	}
	if p.AccessLog != "" {
		server["logs"] = map[string]any{"default_logger_name": accessLogger}
	}
	if errs := errorRoutes(vhosts); len(errs) > 0 {
		server["errors"] = map[string]any{"routes": errs}
	}
	if policies, hosts := certificatePolicies(vhosts); len(policies) > 0 {
		server["tls_connection_policies"] = policies
		// The certificate is given: no certificate authority is asked for these names.
		server["automatic_https"] = map[string]any{"skip_certificates": hosts}
	}
	return server
}

// certificatePolicies binds the vhosts that name a certificate to it, by the tag the certificate was loaded with, and
// ends with the policy of every other host. It also returns the hosts bound, which Caddy must not obtain certificates
// for.
func certificatePolicies(vhosts []Vhost) (policies []any, hosts []any) {
	for _, v := range vhosts {
		if v.Certificate == "" {
			continue
		}
		policies = append(policies, map[string]any{
			"match":                 map[string]any{"sni": v.Hosts},
			"certificate_selection": map[string]any{"any_tag": []any{v.Certificate}},
		})
		for _, h := range v.Hosts {
			hosts = append(hosts, h)
		}
	}
	if len(policies) > 0 {
		policies = append(policies, map[string]any{})
	}
	return policies, hosts
}
