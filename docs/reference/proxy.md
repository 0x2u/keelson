# Reverse proxy

The agent drives one reverse proxy, [Caddy](https://caddyserver.com), to serve the routes of its projects and to switch traffic between versions of a service. Caddy obtains and renews TLS certificates itself and redirects HTTP to HTTPS. The agent replaces Caddy's whole configuration, atomically, through its admin API, so a deployment's switch is part of the same configuration as every other route. The switch itself is described in [Deployments](./deployments.md); `GET /v2/server/proxy` shows what the proxy serves.

What belongs to the machine (where Caddy is, certificates, the access log) is in `platform.proxy` of `/etc/keelson/server.yaml`. What belongs to a project (which host goes to which service) is in its `routes`, in `/etc/keelson/projects.d/<project>.yaml`. The complete list of keys is in [Configuration](./configuration.md).

## Serve services on a domain

To put a service on `https://www.example.com`, a server needs a Caddy that Keelson drives, a route and a DNS record.

**1. A Caddy dedicated to Keelson.** The agent replaces its whole configuration on every change, so do not share it with anything else. It must own ports 80 and 443 and reach the host's loopback, where the agent publishes each version of a service.

### Enable the proxy

The simplest way is to let the agent start that Caddy: on the server's **Proxy** tab, **Enable the proxy**. Or from the API, `POST /v2/server/proxy/enable` (signed, no body). The agent, which runs as the unprivileged `keelson` account in the `docker` group, does everything through the container engine:

1. It checks that nothing else listens on ports 80 and 443.
2. It pulls `caddy:2-alpine` (unless the engine has it) and starts the container `keelson-proxy` on the host network, with `--restart unless-stopped`, log rotation (10 MB, 3 files), the volumes `keelson-proxy-data` (certificates) and `keelson-proxy-config`, `/var/log/caddy` mounted at the same path as on the host (the access log), and the agent's `sites` directory read-only at the same path (the files of `static` and `files` services). The container carries the label `keelson.proxy=true`: it is how the agent knows it for its own. A container that has the name and not the label is never touched.
3. It waits for the admin API on `127.0.0.1:2019`.
4. It adds `platform.proxy` (`type: caddy` and `access_log: /var/log/caddy/access.log`) to `server.yaml`, with an edit that keeps the file's comments, and waits until the proxy serves what the agent generates (*in sync*). The agent starts driving the proxy at once; it needs no restart.

The request can be repeated: with everything in place it answers `already_enabled` and changes nothing; with the container stopped (a reboot with Docker down, a `docker stop`) it starts it again (`repaired`). When a Caddy that Keelson did not start already answers on the admin address, it is left running and the agent is only told to drive it (`configured`; a Caddy that is not the agent's is not given the log directory, so no `access_log` is written).

The answer is `{outcome, managed, container, image, config_written, in_sync, message}`. A failure carries a `reason` next to its `code`, and a sentence that says what to do:

| `reason` | `code` | Meaning |
|---|---|---|
| `proxy_ports_busy` | `conflict` | Port 80 or 443 is held by something else. The message names the container when the engine reports it (a container that publishes the port, or one on the host network that may hold it). Also found out when Caddy stops at start because a port is taken. |
| `proxy_image_pull` | `unavailable` | `caddy:2-alpine` could not be pulled: the registry's name does not resolve, a pull limit, no access. Pull it by hand and repeat. |
| `proxy_engine` | `unavailable` | The container engine does not answer, or refuses the agent's account. |
| `proxy_container_foreign` | `conflict` | A container named `keelson-proxy` exists and is not the agent's. Rename or remove it. |
| `proxy_caddy_failed` | `unavailable` | The container started and its admin API does not answer, or it stopped. `docker logs keelson-proxy` says why. |
| `proxy_admin_custom` | `conflict` | `platform.proxy.admin` names an address where nothing answers: the agent only starts a Caddy for the default one. |
| `proxy_not_in_sync` | `unavailable` | Caddy runs and the file is written, but the proxy does not serve what the agent generates yet. The agent keeps trying every 10 seconds. |

`GET /v2/server/proxy/status` (read token) says where a server stands, also when it has no proxy: `configured` (the server file has `platform.proxy`), `admin`, `answering` (the admin API answers now), `managed` (the Caddy is the agent's container) and its `container` (`name`, `image`, `state`).

### Your own Caddy

To run Caddy yourself instead, natively (the admin API on `127.0.0.1:2019`, Caddy's default) or as a container on the host network:

```bash
mkdir -p /var/log/caddy
docker run -d --name caddy --restart unless-stopped --network host \
  --log-opt max-size=10m --log-opt max-file=3 \
  -v caddy_data:/data -v caddy_config:/config \
  -v /var/log/caddy:/var/log/caddy \
  caddy:2-alpine
```

The volume keeps certificates across container replacement; `/var/log/caddy` is where the access log goes (see `access_log`), at the same path for Caddy and for the agent. Stop anything else listening on ports 80 and 443 first, and open them in the server's firewall. The admin API must stay on loopback. Then add `platform.proxy` to the server file (below), or press **Enable the proxy**, which finds the Caddy that answers and only writes the file.

**2. A route** in the project file. `platform.proxy.admin` defaults to `http://127.0.0.1:2019`, so a Caddy on the same host needs no other key.

```yaml
schema: 2
project: blog
services:
  web:
    kind: container
    image: ghcr.io/example/blog
    run: {port: 3000, health: {path: /healthz}}
routes:
  - {host: www.example.com, to: web}
```

**3. DNS.** Create an `A` record (or `AAAA`) for each host of the route that points at the server's public address. If Cloudflare is connected under *Settings → Integrations*, the dashboard can create DNS records for routes, and the server's **Proxy** tab shows whether that is on (*DNS records for routes*). Otherwise create the record yourself. Caddy gets the certificate once the name reaches the server (HTTP-01 on port 80, which also works behind the Cloudflare proxy), so the first HTTPS answer can take a minute.

**Check it works.** Open the server's **Proxy** tab. Each route is listed with what it goes to, its version and whether it is running, and the badge says whether Caddy serves exactly what the agent generates (*in sync*). A project's **Routes** tab lists the routes of the project per environment.

The server's **Settings** tab holds a *Services domain*: the dashboard's *New project* then proposes `<project>.<domain>` as the host of a new project. It is a default only and creates no record.

## Routes

A route sends a host to one thing: services (`to`), a redirect or an address. Routes are a list in the project (`routes:`); an environment that declares `routes:` replaces the project's list in that environment.

| Key | Meaning |
|---|---|
| `host` / `hosts` | The names the route answers for: lowercase letters, digits, `-` and dots. A leading `*.` makes a wildcard; an exact host wins over a wildcard. `{pr}` stands for the pull request number in a [preview](./previews.md). A route needs one of the two keys. |
| `to` | A service name, or an ordered list of `static` and `files` services: the first that has the requested file answers. A container service answers alone: a list takes no container (use `paths` to put a container next to files). A `job` or `database` is refused. |
| `paths` | Rules by path prefix, first match wins: `[{path: /api, to: api}]`. A path starts with `/` and matches itself and everything below it (`/api` matches `/api/users`, not `/apis`). The path is not stripped. Refines a route that has `to`; what no rule matches goes to `to`. |
| `headers` | Headers set on every response of the route, errors included. A header the app sends too is replaced, not repeated. |
| `tls.certificate` | The name of a certificate of `platform.proxy.certificates` to serve for these hosts. |
| `redirect` | `{to, code}` answers every request with a redirect. `code` is 301, 302, 303, 307 or 308 (308 by default). In `to`, `{uri}` (path and query), `{path}`, `{query}` and `{host}` stand for parts of the request. |
| `upstream` | An `http(s)` URL, host and port only, for something that is not a Keelson service (a program run by systemd, say). The `Host` header of the visitor is kept. |
| `access.allow` | IP addresses or CIDR ranges that may reach the route; everyone else gets `403`. Behind trusted proxies the address is the client's, not the proxy's. |

A project may have routes and no service at all (the dashboard behind the proxy, a redirect): its `upstream` and `redirect` routes are served, nothing is deployed for them. A route takes exactly one of `to`, `redirect` or `upstream`, and a host is answered by one route only, across all the projects and environments of the server (the file is refused otherwise). A route may only reach services on one server.

```yaml
schema: 2
project: shop
services:
  web:
    kind: container
    image: ghcr.io/example/shop-web
    run: {port: 3000, health: {path: /healthz}}
  api:
    kind: container
    image: ghcr.io/example/shop-api
    run: {port: 8080, health: {path: /healthz}}
  landing:
    kind: static
    from: ["landing/**"]
    serve:
      not_found: 404.html
      immutable: ["/assets/*"]
routes:
  - host: shop.example.com
    to: web
    paths:
      - {path: /api, to: api}
    headers: {X-Frame-Options: DENY}
  - {host: example.com, to: landing, tls: {certificate: origin}}
  - {host: www.example.com, redirect: {to: "https://shop.example.com{uri}", code: 301}}
  - {host: admin.example.com, upstream: "http://127.0.0.1:3100", access: {allow: [203.0.113.0/24]}}
```

### Files: static and files services

A `static` or `files` service is a directory of versions behind a `current` link that the proxy serves. How the files are answered is the service's `serve:` block (`static` only), not the route's:

| Key | Default | Meaning |
|---|---|---|
| `index` | `index.html` | The file of a directory (`/blog` redirects to `/blog/`). |
| `try_files` | `{path}`, `{path}.html`, `{path}/` | Tried in order for a request path, so `/about` serves `about.html`; anything else is a 404. |
| `not_found` | none | A file of the directory served with status 404 for every miss, with the route's `headers`. |
| `immutable` | none | Path globs answered with `Cache-Control: public, max-age=31536000, immutable`. Put hashed assets there, never HTML. |

With a list in `to`, the first service that has the file answers, and the last one answers with its own not-found page when none has it. A stopped service answers `503` (`This service is stopped.`).

## `platform.proxy`

The machine's side, in `server.yaml`:

```yaml
schema: 2
kind: server
server: node-a
platform:
  proxy:
    type: caddy                      # the only value, and the default
    admin: http://127.0.0.1:2019     # Caddy's admin API (default)
    acme_email: ops@example.com      # optional: the contact the certificate authority uses
    # tls: internal                  # Caddy's local CA instead of a public one (development)
    access_log: /var/log/caddy/access.log   # the same path for Caddy and for the agent
    trusted_proxies: [173.245.48.0/20, 103.21.244.0/22]
    client_ip_header: CF-Connecting-IP
    certificates:
      - {name: origin, cert_file: /etc/keelson/tls/origin.pem, key_file: /etc/keelson/tls/origin.key}
```

| Key | Default | Meaning |
|---|---|---|
| `type` | `caddy` | Only `caddy` is accepted. |
| `admin` | `http://127.0.0.1:2019` | The `http(s)` URL of Caddy's admin API. |
| `acme_email` | none | Contact address for the certificate authority. |
| `tls` | empty | Empty for public certificates (ACME); `internal` for Caddy's own local CA. |
| `access_log` | none | An absolute path, the same for Caddy and on the host. Caddy writes one JSON line per request it serves (kept off Caddy's own output, rotated by Caddy at 100 MB); the agent reads it for the traffic of the services. |
| `trusted_proxies` | none | Ranges (CIDR or plain IPs) of the proxies in front of this Caddy. Their headers are believed. |
| `client_ip_header` | none | The header a trusted proxy puts the client in. Needs `trusted_proxies`. |
| `certificates` | none | Certificates served as they are: `name` (lowercase letters, digits, `-`, `_`, unique), `cert_file` and `key_file` (PEM, absolute paths *as Caddy sees them*). |

**Certificates.** A route that names a certificate with `tls.certificate` gets it for its hosts, and Caddy asks no certificate authority for those names. The other names keep using ACME. The agent does not read the files itself, so a wrong path shows up as Caddy refusing the configuration. With Caddy in a container, mount the directory at the same path.

**Trusted proxies and the client address.** Behind a CDN, Caddy sees the CDN's address, not the visitor's. `trusted_proxies` lists the ranges whose headers Caddy believes, and `client_ip_header` names the header they put the client in. Every reverse proxy route then sends its upstream `X-Forwarded-For: <real client address>`, overwriting what the client wrote. A request from outside `trusted_proxies` is never believed. Without `trusted_proxies`, Caddy's own defaults apply. `access.allow` and the access log use the same address.

**Access log and traffic.** With `access_log`, Caddy writes a JSON line per request (the client address Caddy worked out in `request.client_ip`, the method, host, URI, status, duration and size) with mode `0644`; the directory, writable by root only, keeps it to the machine. The agent reads the file as it grows, at the same path on the host (with Caddy in a container, mount the directory at the same path, as above), and keeps per host and per minute the requests, the answers by status class, the bytes and the latency (p50, p95, p99), for 48 hours, then per hour for 30 days, with the latest 5xx answers. The dashboard shows it on the service page and the server's Traffic tab; `GET /v2/traffic` gives it. Caddy rolls the file at 100 MB; the agent follows it across a roll and a restart without counting a line twice. A tool on the host (fail2ban, say) can read the same file: filters for the JSON lines are in [`examples/fail2ban-caddy`](../examples/fail2ban-caddy/).

**Traffic alerts.** `traffic.errors` is sent when a host answers at least `traffic_error_percent` (default 5) percent of its requests over 5 minutes with a 5xx, and has served at least `traffic_min_requests` (default 20) in that time; it is critical from 50 %. `traffic.recovered` follows once the share is under half the threshold. Both are in `notifications.thresholds` of the server file and need the access log. Requests for a host no route answers (scanners, stale names) never alert.

**Static roots.** A `static` or `files` service is served from the agent's data directory, so Caddy must see that directory at the same path: with a container, mount it read-only. The image starts with a default configuration that serves a placeholder on port 80; the agent replaces it at startup.

## Canary routing

During a [canary deployment](./deployments.md) the route of the service sends two upstreams, the serving version and the new one, and shares visitors between them with Caddy's own selection: each visitor gets a version by the weights of the current step and keeps it with a cookie (`keelson_canary`) until the step changes. A visitor that refuses cookies is drawn again at every request. When the deployment ends, the route goes back to one upstream.

## Drift

The agent compares what Caddy serves with what it generates and applies its configuration again when they differ. **A restarted or recreated Caddy, even with no service at all, gets every route back within the reconcile period (10 seconds).** When the live configuration was not what the agent had applied, it raises `proxy.drifted` ([Notifications](./notifications.md)), at most once an hour while the drift lasts. `GET /v2/server/proxy` reports `in_sync: false` for a drift not yet put right; it is absent, with `live_error`, when Caddy could not be read.

## Reading the proxy

`GET /v2/server/proxy` (read token; `503` while the server has no proxy, see [Enable the proxy](#enable-the-proxy)) answers:

| Field | Meaning |
|---|---|
| `type`, `admin` | The proxy and the address of its admin API. |
| `in_sync`, `live_error` | Whether the live configuration is exactly the generated one, or why that could not be read. |
| `generated` | The whole configuration the agent loads, as JSON. Paths of certificate keys are replaced by the certificate's name. |
| `routes` | Each route of the proxy: `kind` (`service`, `files`, `redirect`, `upstream`), `hosts`, `service`, `target` (`host:port`, the redirect, the upstream or the files root), `version` and whether it `running`. |
| `unrouted` | Services that declare a port and have no route yet, with the reason. |

`GET /v2/projects/{project}/routes` lists the routes of one project per environment. Reading applies nothing. See [API](./api.md) for the conventions.
