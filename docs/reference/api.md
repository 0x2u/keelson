# API

The agent serves a versioned HTTP API under `/v2` on its listener (`127.0.0.1:7070` by default), or over its outbound connection for an agent that connects out ([relay](./relay.md)). The dashboard, the [GitHub Action](../github-action.md) and `curl` all use it. The dashboard also exposes its own REST API for scripts and the MCP server ([below](#the-dashboards-operator-api)).

The endpoint table is `agent/internal/apitypes/endpoints.go`: the handlers register exactly those routes, and the dashboard's TypeScript client is generated from the same types, so this page and the code do not drift.

## Conventions

- **Bodies** are JSON. Unknown fields are refused. A body is at most 64 KiB, except `PUT /v2/secrets` and the configuration endpoints (`.../config`, `.../config/validate`), which take 2 MiB (`413` above that).
- **Times** are RFC 3339 in UTC, **durations** are numbers of seconds in fields named `*_seconds`, **sizes** are bytes. A list is `[]`, never `null`.
- **A service reference** `{ref}` is `project/service@environment`, the environment defaulting to `production`. It is **one path segment**: escape the slash as `%2F`, as in `/v2/services/shop%2Fweb@production/deployments`.
- **Every write** (`POST`, `PUT`, `PATCH`, `DELETE`) is signed, every read carries the bearer token ([Authentication](#authentication)).
- A request that runs longer than 10 seconds is cut, except the streams and the artifact transfers.

## Authentication

| Class | Routes | Credential |
|---|---|---|
| `public` | `GET /v2/health`, `POST /v2/enroll` | none (enrolment's credential is the one-time code in its body) |
| `read` | every other `GET` | `Authorization: Bearer <token>`, the agent's API token (at least 32 characters) |
| `signed` | every `POST`, `PUT`, `PATCH` and `DELETE` | an HMAC signature keyed with the deploy secret (at least 32 characters, different from the token) |

The read token never authorises a change. A write needs the signature and nothing else: it does not also need the bearer token. An unknown route or a missing credential answers `401` before anything else is said, so routes cannot be enumerated.

With mutual TLS configured, every request without a verified client certificate, whatever its path or method, is refused with `401 {"code": "unauthorized", "error": "client certificate required"}` before any handler runs, `POST /v2/enroll` excepted ([Servers](./servers.md#enrolling-the-dashboard-with-a-one-time-code)).

An optional `X-Keelson-Actor` header (40 printable characters at most) labels the sender in the audit log. It is not signed: it labels, it does not authenticate.

### Signed requests

Send the hex HMAC-SHA256, keyed with the deploy secret, of

```
<unix timestamp> \n <nonce> \n <METHOD> \n <request URI with query, as sent> \n <hex sha256 of the body>
```

in `X-Keelson-Signature`, with the timestamp in `X-Keelson-Timestamp` and the nonce in `X-Keelson-Nonce`. The nonce is any string of 8 to 64 bytes without a line break that no other request shares (16 random bytes in hex is the usual choice). The request URI is the path with its query exactly as it goes on the wire, so `%2F` stays `%2F`. The body hash is that of the empty string when there is no body. Rules:

- A timestamp more than **5 minutes** from the agent's clock is refused (`401`).
- A request without a nonce, or with one outside 8 to 64 bytes, is refused (`401`).
- A signature the agent has already accepted is accepted **once**: a replay gets `401`. A valid signature is recorded before the request runs. Two identical requests in the same second carry two nonces and so are two requests; to retry a request, sign it again with a new nonce.
- A request to `PUT /v2/artifacts/import` signs the request without its body: the archive is checked against the SHA-256 in the signed query.
- A bad signature, a missing header and an expired timestamp all answer the same `401 unauthorized`; the reason is in the agent's log only.

```bash
# Deploy tag abc123 of the service shop/web in production.
url=http://127.0.0.1:7070
path='/v2/services/shop%2Fweb@production/deployments'
body='{"tag":"abc123"}'
ts=$(date +%s)
nonce=$(openssl rand -hex 16)
bodyhash=$(printf '%s' "$body" | openssl dgst -sha256 | awk '{print $NF}')
sig=$(printf '%s\n%s\n%s\n%s\n%s' "$ts" "$nonce" POST "$path" "$bodyhash" \
  | openssl dgst -sha256 -hmac "$(cat /etc/keelson/deploy-secret)" | awk '{print $NF}')
curl -X POST "$url$path" \
  -H "X-Keelson-Timestamp: $ts" -H "X-Keelson-Nonce: $nonce" -H "X-Keelson-Signature: $sig" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: deploy-abc123' \
  -d "$body"
```

The answer is `202` with the deployment (`id`, `status`, `steps`...). Follow it with `GET /v2/deployments/{id}` or its event stream ([below](#streams)).

A read:

```bash
curl -H "Authorization: Bearer $(cat /etc/keelson/token)" \
  'http://127.0.0.1:7070/v2/deployments?project=shop&status=failed&limit=10'
```

### Mutual TLS

A directly reached agent started with `--tls-client-ca` accepts TLS 1.3 only and requires a client certificate signed by that CA. With `curl`, add `--cacert ca.crt --cert client.crt --key client.key` to either request above and use `https://`. An agent that connects out has no listener to protect: the dashboard's requests arrive over its outbound connection ([relay](./relay.md)).

## Idempotency, ETag, pagination

**Idempotency-Key** (writes). A write that carries `Idempotency-Key: <key>` (200 characters at most) and repeats a key already used with the **same method and path** within 24 hours gets the recorded answer, flagged `Idempotent-Replayed: true`, and does nothing again. The same key on another method or path is refused with `409 conflict`. A retry that arrives while the first attempt still runs waits for its answer. Only successes and refusals that will not change are recorded: `409`, `429`, `413` and `5xx` are not, so a retry after a `busy` runs again. Artifact transfers are never recorded. The key is checked after the signature, so a retried request is signed again.

**ETag** (reads). Every successful `GET` that answers JSON carries a strong `ETag`. Send it back as `If-None-Match` and an unchanged answer is `304` with no body. Configuration files are not changed with `If-Match`: they carry a `hash`, sent back as `base_hash` ([below](#configuration-files)).

**Pagination.** Every list answers a page, `{"items": [...], "next": "<cursor>"}`. `next` is absent on the last page. Query: `limit` (default 50, at most 500, larger values are lowered) and `cursor` (the previous `next`). Cursors are opaque and stable: a page does not shift when items appear or vanish between two requests. Lists that are always complete (secrets, connections) still answer a page.

```bash
curl -H "Authorization: Bearer $TOKEN" 'http://127.0.0.1:7070/v2/deployments?limit=2'
curl -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:7070/v2/deployments?limit=2&cursor=$NEXT"
```

## Errors

Every failure is JSON:

```json
{"error": "a sentence for a person", "code": "conflict", "reason": "", "issues": [], "hash": ""}
```

`code` is stable: key on it, never on the message. `reason` (a finer kind of failure, for the requests that document some: [enabling the proxy](./proxy.md#enable-the-proxy)), `issues` (where and why a document is refused, with its path, line and code) and `hash` (the current hash, with `changed`) are present only when they apply. The message never carries a secret.

| `code` | Status | Meaning |
|---|---|---|
| `invalid` | 400 | Malformed request, or a document that is refused (see `issues`). Also `405` for a wrong method, `413` for a body that is too large. |
| `unauthorized` | 401 | No valid credential: no token, a bad, replayed or expired signature, a missing client certificate. |
| `forbidden` | 403 | The credential is valid and may not do this. Also `429` on too many failed enrolment attempts (with `Retry-After`). |
| `not_found` | 404 | The object, or the route, does not exist on this server. |
| `changed` | 409 | The `base_hash` of a write is not the document's hash any more; `hash` is the current one. |
| `busy` | 409 | The same request will work later: another deployment, build, restore or backup holds the service, the build queue is full, a configuration is being applied. Also `429` when 32 streams already run. |
| `conflict` | 409 | The request contradicts the state: a deployment of a stopped service, a confirmation that does not match, a connection still in use, an idempotency key used elsewhere, a change that needs `force` (`issues` lists the warnings). |
| `unavailable` | 503 | A dependency does not answer (Docker, the proxy, a backup destination) or the agent is stopping. A signed request on a full disk answers `507` with this code. |
| `internal` | 500 | The agent failed; the cause is in its log. |

## Streams

A stream answers `text/event-stream`. Each frame is `event: <name>`, `data: <JSON>` and, for the server's event stream, `id: <seq>`. A `: ping` comment line every 15 seconds keeps proxies and the relay from closing an idle stream. At most 32 streams run at once; more get `429 busy`. Closing the request closes the stream.

| Stream | Events | Data |
|---|---|---|
| `GET /v2/services/{ref}/logs?tail=&since=&stream=&replica=` | `log`, then `end` or `error` | `{time, stream: "stdout"\|"stderr", line}`. `tail` defaults to 200 lines. For a service with replicas, the lines of all of them in the order they were written, each with its `replica`; `replica=` keeps one. |
| `GET /v2/services/{ref}/stats/stream` | `stats`, then `end` or `error` | `{time, cpu_percent, mem_usage, mem_limit, mem_percent, net_rx_bytes, net_tx_bytes, pids}`, one a second. The sum of its replicas for a service that has several; `?replica=` reads one. |
| `GET /v2/deployments/{id}/events?after=` | `event`, then `end` when the deployment is over, or `error` | `{seq, time, level, message, step}`. Replays from the first line (or after `after`), then follows. |
| `GET /v2/events?after=&project=&service=&env=` | one per event below | `{seq, time, type, project, service, env, deployment_id, data}` |

`error` carries `{"error": "stream interrupted"}`.

### The server's event stream

`GET /v2/events` says **what changed**, not the new state: a client re-reads the object it shows (snapshots carry an `ETag`, so an unchanged one costs a `304`). Without a position, the stream starts with what happens from now on. To resume, send `Last-Event-ID: <seq>` (or `?after=<seq>` where a header cannot be set); `GET /v2/info` gives `last_event_seq` to start a client from the position of the snapshots it just read. When the events a client missed were pruned, or the agent's database is another one, the stream starts with a `resync` event: re-read everything. The filters `project`, `service` and `env` keep the events about those; events about the server itself always come.

| Event | When | `data` |
|---|---|---|
| `resync` | the position is too old or unknown | none |
| `deployment.created`, `deployment.updated`, `deployment.finished` | a deployment was created, changed status or step, reached a final status | the deployment summary |
| `service.state` | the state of a service changed | `{state, previous, version}` |
| `environment.updated`, `environment.removed` | an environment instance was created, deployed into, or removed | the environment, or `{project, name}` |
| `config.changed` | a configuration file changed | `{project, hash, source}` (`project` absent for the server's file; `source` is `startup`, `api`, `file` or `restore`) |
| `secrets.changed` | secrets of a scope changed | `{scope, changed, removed}`: names only |
| `connection.changed` | the secrets of a connection changed, or it was deleted | `{name, deleted}` |
| `job.run` | a run of a job started or ended | the run |
| `proxy.drift` | the proxy's live configuration stopped or started matching what the agent generates | `{in_sync}` |

```bash
curl -N -H "Authorization: Bearer $TOKEN" -H 'Last-Event-ID: 1042' 'http://127.0.0.1:7070/v2/events?project=shop'
```

## Configuration files

`GET /v2/projects/{project}/config` and `GET /v2/server/config` answer `{content, hash, applied_hash, modified_at, error, issues}`. `hash` is the file on disk, `applied_hash` the one in force; they differ while the file on disk is refused (`error` says why, with file and line) and the agent keeps running the last good one. `content` never holds a secret value.

To change a file, send the `hash` you read back as `base_hash`:

- `PUT` replaces the whole file (`content`, `base_hash`, `comment`, `force`). A project file that does not exist yet is created when `base_hash` is absent.
- `PATCH` applies a list of `ops` to the document with its comments kept, all or nothing.
- `POST .../config/validate` checks `content` or `ops` without saving (same validation as `keelson-agent config validate`).
- `POST .../config/versions/{id}/restore` puts an older version back, with the same guard.

A stale `base_hash` is `409 changed` with the current `hash`. A change that needs acknowledgement (removing a service, changing the proxy) is `409 conflict` with the warnings in `issues` until `"force": true` is sent. The agent validates, writes atomically, records a version and applies the file without a restart. See [Configuration](./configuration.md).

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:7070/v2/projects/shop/config | jq -r .hash
```

## All routes

Auth: `read` is the bearer token, `signed` the HMAC signature, `public` nothing. A `{ref}` is a service reference as one path segment.

### The server

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/health` | public | Liveness probe: `{"ok": true}`. |
| `GET /v2/info` | read | Name, version, API (`v2`), schema, `read_only`, labels, the hash of the server file, `last_event_seq`. |
| `GET /v2/system` | read | The machine, the engine, the build capacity and queue, what the agent keeps. |
| `GET /v2/system/health` | read | The machine's own condition, read only, each check with a category (`exposure`, `containers`, `system`, `resources`) and a status (`ok`, `info`, `warn`, `critical`, `unknown`): ports Docker publishes past the firewall, databases and control ports on a public address, UDP amplifiers, other open ports, containers that can take over the machine, pending package updates and a restart waiting (looked at in the background every few hours: `unknown` until the first look, and when the package lists are over a week old), SSH, the firewall, disk, memory. What the agent may not read answers `unknown`. Kept a few minutes. |
| `GET /v2/system/disk` | read | The engine's accounting of its disk: images, containers, volumes, build cache. `cleanup` lists the images a clean up may remove; an agent that cannot clean up leaves it out. |
| `POST /v2/system/cleanup` | signed | `{images, build_cache}`: removes those of the named images that are still unused (of those in `cleanup`) and, with `build_cache`, the build cache not in use. Never a volume. Answers `{images, image_bytes, build_cache_bytes, error}`; `409` while a build runs. |
| `GET /v2/system/image-updates` | read | The images of the running containers and what their registries have now: `{enabled, every_seconds, items}`, an item being `{id, image, used_by, untracked, checked_at, error, rebuilt, newer, major}`. `untracked` is `pinned` or `unlisted` for an image no update is looked for. `enabled` is false without `platform.image_updates`. |
| `GET /v2/system/images` | read | The images of the running containers and how many known vulnerabilities each has: `{enabled, every_seconds, scanner, database_at, problem, items}`, an item being `{id, image, used_by, scanned_at, error, os, found, fixable, accepted_fixable}` with `found`, `fixable` and `accepted_fixable` (those of `fixable` that every service running the image accepts) counted by severity. `enabled` is false without `platform.image_scan`. |
| `GET /v2/system/images/{id}` | read | One of them with its vulnerabilities, the most severe first and at most 2000: `{id, severity, package, installed, fixed, title, path, url, accepted, acceptances}`; `acceptances` lists the services that accept it (`{project, service, env, reason, until}`), and `accepted` is true when every service running the image does. |
| `GET /v2/system/history?range=` | read | The host's load, memory and disk over time (`range` 24h, 7d or 30d), and `disk_forecast`: when the disk is full if it keeps filling as it did over the last week. |
| `GET /v2/capabilities` | read | The capabilities (implemented and reserved) and the connection types. |
| `GET /v2/metrics` | read | Prometheus metrics ([Metrics](./metrics.md)). |
| `GET /v2/events` | read | The server's event stream (SSE, resumes with `Last-Event-ID`). |
| `POST /v2/enroll` | public | Redeem a one-time enrolment code for a dashboard's credentials. |
| `GET /v2/server/backups`, `POST /v2/server/backups` | read, signed | The backups of [the server itself](./databases.md#the-server-itself): schedule, last run, what the destinations hold. Back it up now (answers when it ended; `ok: false` says why it failed). |
| `PUT /v2/server/dashboard-backup?name=&sha256=&keep=` | signed | Keep a copy of a dashboard's own data: the raw body (gzip, 256 MiB at most) is checked against `sha256`, encrypted to the keys of `platform.backups` and stored in its destinations; the newest `keep` of that `name` stay. Like an artifact, the body is not covered by the signature: its digest is. |
| `POST /v2/server/backups/restore` | signed | `{backup, identity, apply?}`: say what a backup of a server holds and what restoring it here changes; with `apply`, restore it. |
| `GET /v2/server/credentials`, `POST /v2/server/credentials/rotation`, `.../{id}/confirm`, `DELETE .../{id}` | read, signed | [Rotate the server's credentials](./servers.md#rotating-a-servers-credentials). `GET /v2/info` reports the end of the server certificate and of its authority in `certificates`. |

### Projects and configuration

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/projects` | read | The projects of this server. |
| `GET /v2/projects/{project}` | read | One project: source, environments, services, routes, notifications, issues. |
| `GET /v2/projects/{project}/review` | read | `{items: [{rule, severity, service, envs, title, detail, fix}]}`: what is [missing or risky](../dashboard.md#the-review-of-a-project) in the way the project runs, the warnings first. |
| `GET /v2/projects/{project}/config` | read | The project's file, with its hash. |
| `PUT /v2/projects/{project}/config` | signed | Replace the project's file (or create it without a `base_hash`). |
| `PATCH /v2/projects/{project}/config` | signed | Edit the project's file by a list of operations, comments kept. |
| `POST /v2/projects/{project}/config/validate` | signed | Check a project file, or edits to it, without saving. |
| `DELETE /v2/projects/{project}?volumes=keep\|delete` | signed | Stop the project's services and remove its file. `volumes` is required: data is never deleted by omission. |
| `GET /v2/projects/{project}/config/versions` | read | The history of the project's file, newest first. |
| `GET /v2/projects/{project}/config/versions/{id}` | read | One version, with its content. |
| `POST /v2/projects/{project}/config/versions/{id}/restore` | signed | Put an older version back. |
| `GET /v2/server/config` | read | The server's file, with its hash. |
| `PUT /v2/server/config` | signed | Replace the server's file. |
| `PATCH /v2/server/config` | signed | Edit the server's file by operations. |
| `POST /v2/server/config/validate` | signed | Check the server file, or edits to it, without saving. |
| `GET /v2/server/config/versions` | read | The history of the server's file. |
| `GET /v2/server/config/versions/{id}` | read | One version, with its content. |
| `POST /v2/server/config/versions/{id}/restore` | signed | Put an older version back. |

### Services

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/projects/{project}/services?env=&kind=` | read | The services of a project, one per environment. |
| `GET /v2/services/{ref}` | read | One service of an environment: computed state, what serves, what is stale, its last deployment. |
| `GET /v2/services/{ref}/logs` | read | The container's log (SSE). |
| `GET /v2/services/{ref}/logs/search?q=&level=&stream=&since=&until=&limit=` | read | The lines that match in the log of the container that serves and in every past one, newest first: `{lines: [{time, stream, line, level, log}], logs, of, more}`. `level` (`debug`, `info`, `warn`, `error`) keeps the lines that say they are at least that serious; `log` is the id of the past log a line is in. `limit` is 500 by default, 2000 at most; `more` says that older lines may match. |
| `GET /v2/services/{ref}/logs/past` | read | The logs of the containers that are gone, newest first: `{id, container, version, deployment_id, ended_at, from, to, lines, bytes, truncated}`. |
| `GET /v2/services/{ref}/logs/past/{id}?q=&stream=&limit=` | read | The newest lines of one past log that contain `q` (whatever the case), oldest first, with `matched`, how many do in all. `limit` is 1000 by default, 5000 at most. |
| `GET /v2/services/{ref}/stats?range=` | read | The recorded resource history. |
| `GET /v2/services/{ref}/stats/stream` | read | Live resource readings (SSE). |
| `GET /v2/services/{ref}/availability?range=` | read | How much of the window the service was up, and its incidents. |
| `POST /v2/services/{ref}/actions` | signed | `{"action": "start"\|"stop"\|"restart"}` the running service. A service the file stops (`enabled: false`) cannot be started by an action. |

### Deployments

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/deployments` | read | Deployments, newest first. Filters: `project`, `service`, `env`, `status`, `kind`, `trigger`, `change_id`, `waiting_for`, `since`. |
| `GET /v2/deployments/{id}` | read | One deployment with its steps and approval. |
| `GET /v2/deployments/{id}/events?after=` | read | The log of a deployment (SSE). |
| `POST /v2/services/{ref}/deployments` | signed | Deploy a version. Body: at most one of `version`, `tag`, `digest`, `sha` (none means what the file names), plus `branch`, `trigger`, `change_id`, `committed_at`, and with `sha` a `source` (`{url, token}`, or `{url, public: true}` with no token for a public repository: the archive of the commit, see [Builds](./builds.md#where-the-source-comes-from)). Answers `202`. |
| `POST /v2/deployments/{id}/cancel` | signed | Cancel a pending or running deployment. |
| `POST /v2/deployments/{id}/approve` | signed | Approve a deployment behind a manual gate (`{"comment"}`). It stays `pending` until the gate has all its `approvals`; `409` for a second approval by the same person, or by who asked where the gate refuses it. |
| `POST /v2/deployments/{id}/reject` | signed | Reject one. |
| `POST /v2/deployments/{id}/retry` | signed | Deploy the same version again as a new deployment. |
| `POST /v2/services/{ref}/rollback` | signed | Roll back to the version served before the last deployment. |
| `POST /v2/services/{ref}/promote` | signed | `{"to": "<environment>"}`: deploy to another environment exactly what serves here, with no rebuild. |

A deployment names a version, never a repository: the image repository comes from the project file, so a caller cannot make the agent run an arbitrary image. See [Deployments](./deployments.md).

### Environments

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/projects/{project}/environments` | read | Declared environments, templates and generated instances. |
| `PUT /v2/projects/{project}/environments/{pr}` | signed | Create the environment of pull request number `pr` from its template, or deploy into it (renews its lifetime). Body `{template, services: {<name>: <deploy request>}}`. `201` when created. |
| `DELETE /v2/projects/{project}/environments/{pr}` | signed | Remove it (`204`). |

See [Previews](./previews.md).

### Jobs

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/services/{ref}/runs` | read | The runs of a job (or the backups and restores of a database), newest first. |
| `POST /v2/services/{ref}/runs` | signed | Run the job now, outside its schedule (`{"note"}`). Skips with `busy` when a run is going. |

See [Jobs](./jobs.md).

### Databases

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/services/{ref}/backups` | read | The backups at the database's destination, newest first. |
| `GET /v2/services/{ref}/live` | read | What the database server says: version and size. |
| `POST /v2/services/{ref}/backups` | signed | Back up now (`202`). |
| `POST /v2/services/{ref}/restore` | signed | Restore a backup into a new database, or over the live one with a confirmation (`202`). |
| `POST /v2/services/{ref}/restore-test` | signed | Restore a backup into a scratch database and compare it with the live one (`202`). |
| `GET /v2/services/{ref}/restore-tests` | read | The restore tests, newest first. |
| `POST /v2/services/{ref}/verify-key` | signed | Prove that an age identity opens a backup. |
| `POST /v2/services/{ref}/clone` | signed | Replace this database's data with a copy of another's, after a safety backup. |
| `POST /v2/services/{ref}/rotate-password` | signed | Change the password of a managed database; the services that use it become stale. |
| `GET /v2/server/postgres` | read | The platform's shared PostgreSQL: its state and managed databases. |
| `GET /v2/proofs` | read | The latest proofs: keys that opened a backup, restore tests, alerts delivered. |

The age identity of a restore travels in the request, is held in memory and is never stored, logged or echoed. See [Databases](./databases.md).

### Secrets and connections

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/secrets?scope=` | read | The secrets of a scope: names and dates, never values. |
| `PUT /v2/secrets` | signed | `{scope, set: {NAME: value}, unset: [NAME]}`: all or nothing. The services that use a changed name become stale. |
| `DELETE /v2/secrets?scope=` | signed | Delete every secret of a scope. |
| `GET /v2/connections` | read | The connections: non-secret fields, which secrets are set, who uses them. |
| `PUT /v2/connections/{type}/{name}` | signed | Write the secret fields of a connection (write-only). |
| `DELETE /v2/connections/{type}/{name}` | signed | Delete the secret half; refused while a service uses it. |
| `GET /v2/connections/{type}/{name}/fingerprint` | read | A keyed hash of the connection's secrets, to compare servers. |
| `POST /v2/connections/{type}/{name}/test` | signed | Test the connection without changing it: a `telegram`, `slack_webhook` or `smtp` one sends a test message. |

A scope is written `server`, `project:shop`, `env:shop/@staging`, `service:shop/web@staging`, `preview:shop/@previews` (every environment generated from that template) or `build:shop/web@production` (build variables, which are not secrets). Values appear only in the request that sets them. See [Environment](./environment.md) and [Connections](./connections.md).

### Routes, proxy, observed

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/server/proxy` | read | The reverse proxy: routes, drift, the generated configuration. `503` on a server with no proxy. |
| `GET /v2/server/proxy/status` | read | Whether the server can serve routes: the proxy the agent drives, whether its admin API answers, whether Keelson started the Caddy. Answers on a server with no proxy. |
| `POST /v2/server/proxy/enable` | signed | Start a Caddy container the agent owns, add `platform.proxy` to the server file and wait until the proxy is in sync ([Proxy](./proxy.md#enable-the-proxy)). Does nothing that is already done. |
| `GET /v2/projects/{project}/routes` | read | The routes of a project, per environment. |
| `GET /v2/server/observed` | read | Containers Keelson shows and does not manage. |
| `POST /v2/server/observed/{container}/adopt` | signed | Write a service of the production environment from the real state of an observed container, then manage the running container as it is, without recreating it; the service's first deployment replaces it ([Deployments](./deployments.md#adopting-a-running-container)). When the file is written and the container cannot be taken over, the answer is an error that says the file stays. |

See [Proxy](./proxy.md).

### Notifications, activity

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/notifications/history` | read | The notifications raised and how their delivery ended, newest first. |
| `POST /v2/notifications/server` | signed | Tell this server's channels that another one, `{server, state, since}`, stopped answering (`unreachable`) or answers again (`recovered`). Answers `{channels}`, those the message goes to: none when this server does not send the event. |
| `POST /v2/notifications/test` | signed | Send a test notification on every channel. |
| `GET /v2/audit?project=&actor=&since=` | read | The audit log: every write the agent acted on, newest first. |
| `GET /v2/delivery?project=&service=&env=&days=` | read | Delivery performance ([Delivery](./delivery.md)). |

### Artifacts between servers

| Route | Auth | Summary |
|---|---|---|
| `POST /v2/artifacts/export` | signed | Stream an artifact (an image, a version of a static or files service) to the caller as `application/x-tar`; its SHA-256 is in `X-Keelson-Sha256`. Body: `{project, service, env, version, kind: "image"\|"version"}`. |
| `PUT /v2/artifacts/import?project=&service=&env=&version=&kind=&sha256=` | signed | Receive the archive as the raw body (`application/x-tar`, 8 GiB at most) and record it as a version of the service. The body must hash to `sha256`. `existed: true` when the version was already there. |

This is how one machine hands a build to the server that runs it ([Builds](./builds.md)). The body is streamed in both directions, never held in memory.

## The dashboard's operator API

The dashboard serves its own REST API under `/api/v1` for scripts and the [MCP server](../mcp.md). It is not the agent's `/v2`: it adds a token model, an audit trail and a view across servers.

**Tokens.** `Authorization: Bearer kst_...` (`kst_` and 43 characters). Tokens are created in the dashboard, shown once, stored only as a SHA-256, and have a name, an expiry (30 days by default, 365 at most), optionally a list of servers and of projects, and a **scope**; each scope includes the ones before it:

| Scope | Allows |
|---|---|
| `read` | Everything the dashboard shows, and nothing it changes. |
| `deploy` | Read, plus deploying, rolling back, promoting, approving, cancelling and retrying deployments (and cancelling a build handed to another server), starting, stopping and restarting services, running jobs and backups, restore tests, key checks, previews and test notifications. |
| `config` | Deploy, plus editing the server's and projects' files (and restoring a version), deleting a project, adopting a container, secrets, cloning and rotating a database's password. |

A missing, malformed, unknown, revoked or expired token is one `401`; a valid token that may not do this is `403` (audited, with the reason); a client that failed too often gets `429` with `Retry-After`. A token limited to some servers cannot read `/api/v1/audit`.

A `read` or `deploy` token can also be limited to some **projects**: the one to give a CI job. It calls what is about its projects (`services/{ref}`, `projects/{project}`, `deployments/{id}`, `deployments?project=`) and gets the rest without them (`GET /api/v1/servers/{server}` leaves out the machine, its proxy and its other containers). What is about the server (its files, secrets, connections, system) is `403`, and so is a clone, which reads another database. A deployment of another project is `404`.

**Routes.** Everything about one server is `/api/v1/servers/{server}/...`, where `{server}` is the id from `GET /api/v1/servers`:

- **Reads** mirror the agent's `GET` routes that answer JSON, with `/v2` dropped: `/api/v1/servers/{server}/services/{ref}`, `/api/v1/servers/{server}/deployments?status=failed`, `/api/v1/servers/{server}/projects/{project}/config`... The answer is the agent's own body. `{ref}` is `project/service@env` with an escaped slash, and the environment is required.
- **Writes** mirror the agent's signed routes with the same bodies, minus what the dashboard decides itself. The dashboard signs the request with the server's deploy secret. A body field the route does not know is `400`, so a typo cannot send a deploy without its tag. A server whose deploy secret the dashboard does not hold is read-only.
- **Streams.** The endless ones (`/events`, `/stats/stream`) and `/metrics` are not in this API. A service's `/logs` and a deployment's `/events` are collected for a moment and answered as one JSON body: `{"lines": [...], "truncated": false}` (`tail` up to 1000 lines, 256 KiB) and `{"events": [...], "truncated": false}` (500 events at most, `after` to continue).
- **`Idempotency-Key`** (1 to 128 printable characters) is passed to the agent on writes.
- Bodies are 1 MiB at most. Answers are never cached. A failure keeps the agent's `code` and, for a document, its `issues` and `hash`; an agent's trouble the caller did not cause is `502`.

Across servers, read from the dashboard's own copy of what the agents say, with each unreachable server named instead of waited for:

| Route | Scope | Answer |
|---|---|---|
| `GET /api/v1/servers` | read | `{servers: [{id, name, url, transport, reach, version, read_only, can_deploy, last_seen, error}]}`; `can_deploy` is about this token. |
| `GET /api/v1/servers/{server}` | read | One server's page: info, system, projects with their services, proxy, observed containers. |
| `GET /api/v1/projects` | read | `{projects, unreachable}`: the same project grouped across servers. |
| `GET /api/v1/deployments?project=&service=&env=&status=&limit=` | read | `{deployments, unreachable}`: the latest deployments of all visible servers, newest first, each with its `server`. `limit` 1 to 200, default 50. |
| `GET /api/v1/audit?limit=` | read | The dashboard's own audit log (1 to 200 entries). |
| `GET /api/v1/handoffs?server=&project=&service=&env=&status=&limit=` | read | `{handoffs}`: the builds the dashboard handed to another server (`build.on`), newest first, those of the servers the token may see. `status` is `waiting`, `building`, `transferring`, `deploying`, `done`, `failed` or `cancelled`; `limit` 1 to 200, default 50. |
| `GET /api/v1/handoffs/{id}` | read | One handoff, or `404`. |

**A commit of a service that builds on another server.** `POST /api/v1/servers/{server}/services/{ref}/deployments` with `{"sha": ...}` for a service whose project file says `build.on: <builder>` is not forwarded to `{server}`. The dashboard checks the builder, starts the build there and answers **`202`** with a handoff, not a deployment (a `version`, `tag` or `digest` is a plain deployment, answered `200`):

```json
{
  "kind": "handoff",
  "id": "h-3f9a1c0b7d42",
  "status": "building",
  "ref": "shop/web@production",
  "sha": "9fceb02d0ae598e95dc970b74767f19372d61af8",
  "branch": "main",
  "serving": { "id": "SERVER_ID", "name": "server-a" },
  "builder": { "id": "BUILDER_ID", "name": "builder", "deployment_id": "d-7c1e44a2" },
  "message": "Building web on builder; server-a is not touched until the image is ready",
  "created_at": "2026-11-20T12:00:00.000Z",
  "updated_at": "2026-11-20T12:00:00.000Z"
}
```

`builder.deployment_id` is a deployment of the **builder** (`GET /api/v1/servers/{builder}/deployments/{id}` and its `/events` give the log). A commit asked for while another of the same service is being built is `waiting`, with no `builder.deployment_id` yet: it is built when that one is over. Only the newest waits; one it replaces is `cancelled` and `error` says by which. Asking again for a commit that is being built or waits answers the same handoff. `status` goes `building` → `transferring` (the image crosses, checked by its SHA-256) → `deploying` (the serving agent is asked) → `done`, which means the serving agent has the deployment: `serving.deployment_id` appears then, with `version` (the image reference), and from there that deployment is the one to follow. `failed` carries `error`, which says what went wrong and what still serves; `cancelled` and `failed` never touched the serving server's running version. The request is refused before anything is done (`409`, or `503` when the builder does not answer) when the builder is not registered with a deploy secret, is read-only or cannot build. The same `Idempotency-Key` gives back the handoff it began. A handoff is not an agent object: it is the dashboard's own record, kept across restarts (the last 200 are kept).

`POST /api/v1/servers/{server}/handoffs/{id}/cancel` (scope `deploy`, `{server}` is the server that runs the service) stops a handoff that is `waiting`, `building` or `transferring`: the build on the builder is cancelled and nothing reaches the serving server. It answers the handoff (`error` says when the build on the builder could not be stopped); `409` once the serving agent has been asked to deploy (cancel that deployment instead) or when it is over, `404` for another server's handoff.

```bash
curl -H "Authorization: Bearer $KST" https://keelson.example.com/api/v1/servers
curl -H "Authorization: Bearer $KST" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: deploy-abc123' -d '{"tag":"abc123"}' \
  'https://keelson.example.com/api/v1/servers/SERVER_ID/services/shop%2Fweb@production/deployments'
```

Hosting the dashboard, token management and the reverse proxy are in [Hosting](../hosting.md); the dashboard's pages are in [Dashboard](../dashboard.md).
