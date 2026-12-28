# Reverse proxy

The proxy sends each domain to the right service, with HTTPS. Keelson uses [Caddy](https://caddyserver.com), which gets and renews certificates by itself.

- Which domain goes to which service: `routes`, in the **project's** file.
- How the proxy itself works: `platform.proxy`, in the **server's** file.

## Serve services on a domain

1. **Enable the proxy**, once per server: below.
2. **Add a route** to the project, on its *Routes* page or in its file:

   ```yaml
   routes:
     - {host: www.example.com, to: web}
   ```

3. **Point the DNS** to the server: an `A` record with its public address. If Cloudflare is connected, the dashboard can create it.

The certificate comes by itself once the name reaches the server. The first visit can take a minute. Ports 80 and 443 must be open.

The server's *Proxy* page shows every route and whether it works.

### Enable the proxy

On the server's *Proxy* page, press **Enable the proxy**. Keelson starts Caddy in a container named `keelson-proxy`.

If it refuses, the message says what to do:

| `reason` | Meaning |
|---|---|
| `proxy_ports_busy` | Something else uses port 80 or 443. Stop it. |
| `proxy_image_pull` | `caddy:2-alpine` could not be downloaded. |
| `proxy_engine` | Docker does not answer. |
| `proxy_container_foreign` | Another container has the name `keelson-proxy`. Rename it. |
| `proxy_caddy_failed` | Caddy does not start. See `docker logs keelson-proxy`. |
| `proxy_admin_custom` | `platform.proxy.admin` names an address where nothing answers. |
| `proxy_not_in_sync` | Caddy runs, but does not serve the routes yet. The agent keeps trying. |

You can press it again at any time: it repairs what is missing.

### Your own Caddy

If a Caddy already answers on `127.0.0.1:2019`, the same button uses it. **Keelson replaces its whole configuration**, so do not share it with other sites.

```bash
mkdir -p /var/log/caddy
docker run -d --name caddy --restart unless-stopped --network host \
  --log-opt max-size=10m --log-opt max-file=3 \
  -v caddy_data:/data -v caddy_config:/config \
  -v /var/log/caddy:/var/log/caddy \
  -v /var/lib/keelson/sites:/var/lib/keelson/sites:ro \
  caddy:2-alpine
```

The last volume is for `static` and `files` services. Keep the same paths inside and outside. Never open port 2019 to the outside.

## Routes

```yaml
routes:
  - host: shop.example.com
    to: web
    paths:
      - {path: /api, to: api}                  # /api and everything below it
    headers: {X-Frame-Options: DENY}
  - {host: www.example.com, redirect: {to: "https://shop.example.com{uri}", code: 301}}
  - {host: admin.example.com, upstream: "http://127.0.0.1:3100", access: {allow: [203.0.113.0/24]}}
```

A route has one of `to`, `redirect` or `upstream`. A domain can be used once per server.

| Key | Meaning |
|---|---|
| `host`, `hosts` | The domains. `*.example.com` takes all of them, and an exact name wins. `{pr}` is the number of the pull request in a [preview](./previews.md). |
| `to` | The service. Or a list of `static` and `files` services: the first that has the file answers. |
| `paths` | Another service for part of the site. The first match wins, and the path is kept. |
| `redirect` | `{to, code}`. The code is 308 by default. `{uri}`, `{path}`, `{query}` and `{host}` can be used in `to`. |
| `upstream` | The address of something Keelson does not run. |
| `headers` | Added to every answer. They replace those of the application. |
| `access.allow` | Only these addresses may enter. Others get `403`. |
| `access.basic_auth` | [A password](#password-protection). |
| `tls.certificate` | [Your own certificate](#certificates). |
| `proxy` | [Time and size limits](#proxy-tuning). |

An environment that has its own `routes` does not use those of the project.

### Password protection

```yaml
secrets: [STAGING_PASSWORD_ALICE]
routes:
  - host: staging.example.com
    to: web
    access:
      basic_auth:
        users: {alice: STAGING_PASSWORD_ALICE}     # a name, and the secret that holds the password
        except: [/api/health, /webhooks/]
```

Then set the [secret](./environment.md#declaring-and-setting-secrets). A changed password applies in 10 seconds.

| Key | Default | Meaning |
|---|---|---|
| `users` | required | Name to secret. |
| `except` | none | Paths that need no password, and everything below them. |
| `realm` | `restricted` | The text the browser shows. |
| `forward` | `false` | Also gives the password to the application. |

- **While the password is not set, the whole route is closed** (`503`). It is never open by mistake.
- A password has 72 bytes at most.
- The secret must belong to the server, the project or the environment, not to one service.
- With `allow` too, a visitor must pass both.
- A path written in an unusual way (`//`, `..`, encoded dots) always asks for the password.
- Your own Caddy must be 2.8 or newer.

### Proxy tuning

```yaml
routes:
  - host: reports.example.com
    to: web
    proxy: {read_timeout: 5m, max_body: 100m}
```

| Key | Default | Meaning |
|---|---|---|
| `max_body` | none | The largest request. Bigger ones get `413`. |
| `read_timeout` | none | How long the application may stay silent. Also cuts quiet WebSockets. |
| `write_timeout` | none | How long sending it a request may block. |
| `dial_timeout` | `3s` | How long to wait for a connection. |
| `flush_interval` | Caddy's | How often to send on a buffered answer, or `immediate`. |

### Files: static and files services

For a `static` service, `serve:` says how files are answered:

| Key | Default | Meaning |
|---|---|---|
| `index` | `index.html` | The page of a folder. |
| `try_files` | `{path}`, `{path}.html`, `{path}/` | So `/about` finds `about.html`. |
| `not_found` | none | The page for a missing file, such as `404.html`. |
| `immutable` | `/_next/static/*`, `/_astro/*`, `/_app/immutable/*` | Files browsers may keep for a year. Never put HTML there. |

- Files are compressed.
- Browsers ask before they reuse any other file, so a deployment shows at the next page.
- **A page left open keeps working:** its scripts and styles are still found in the last three versions. Raise `keep` if you deploy often.

## `platform.proxy`

In the server's file. The defaults are fine for most servers.

```yaml
platform:
  proxy:
    type: caddy
    acme_email: ops@example.com
    access_log: /var/log/caddy/access.log
    trusted_proxies: [173.245.48.0/20, 103.21.244.0/22]
    client_ip_header: CF-Connecting-IP
    certificates:
      - {name: origin, cert_file: /etc/keelson/tls/origin.pem, key_file: /etc/keelson/tls/origin.key}
```

| Key | Default | Meaning |
|---|---|---|
| `type` | `caddy` | The only one. |
| `admin` | `http://127.0.0.1:2019` | Where Caddy takes its orders. |
| `acme_email` | none | The contact for the certificates. |
| `tls` | public certificates | `internal` for a local authority, in development. |
| `access_log` | none | The log of requests. Needed for the *Traffic* page and its alerts. |
| `trusted_proxies` | none | The addresses of a CDN in front of the server. |
| `client_ip_header` | none | The header in which the CDN gives the visitor's address. |
| `certificates` | none | Your own certificates. |

### Behind a CDN

Without `trusted_proxies`, every visitor seems to come from the CDN. Set it, with `client_ip_header`. Then `access.allow`, the access log and your applications see the real address (`X-Forwarded-For`). Requests from elsewhere cannot fake it.

### Certificates

To use your own, list it in `certificates` and name it in the route: `tls: {certificate: origin}`. The paths are those **Caddy** sees, so mount the folder if it runs in a container.

### Traffic

With `access_log`, the **Logs** of a service also show its visits, even when the service itself writes nothing: status, page, duration, address and browser of the visitor. The part of the address after `?` is left out, as it may hold a token, and so are Keelson's own checks. When two services share a domain by path, the visits are under the one that answers `/`. The live log starts from the end of the file, so it goes back a few hours or days, depending on your traffic. A visitor's address is personal data: anyone who may see the project sees it.

With `access_log`, the *Traffic* page shows requests, errors and response times. They are kept per minute for 48 hours, then per hour for 30 days.

You are warned when 5 % of a site's requests fail over 5 minutes, with 20 requests at least ([thresholds](./notifications.md#in-the-servers-file)).

The log can feed fail2ban: see [`examples/fail2ban-caddy`](../examples/fail2ban-caddy/).

## Good to know

- **If Caddy restarts or loses its routes**, they are back within 10 seconds, and you get `proxy.drifted`.
- **If a service does not answer**, requests wait up to 10 seconds for it before a `502`. A quick restart is not seen.
- **A deployment does not cut** open WebSockets of other services (24 hours at most) or downloads (1 hour).
- **During a [canary](./deployments.md#canary)**, a cookie keeps each visitor on the same version.

## Routes of the API

| Route | Auth | What it does |
|---|---|---|
| `GET /v2/server/proxy` | read | What the proxy serves: `routes`, `unrouted`, `in_sync`, `live_error`, `generated`. No password or key path. `503` with no proxy. |
| `GET /v2/server/proxy/status` | read | `configured`, `answering`, `managed`, `container`. Works with no proxy. |
| `POST /v2/server/proxy/enable` | signed | Starts it. `outcome` is `enabled`, `already_enabled`, `repaired` or `configured`. |
| `GET /v2/projects/{project}/routes` | read | The routes of a project. |
| `GET /v2/traffic` | read | The traffic. |
