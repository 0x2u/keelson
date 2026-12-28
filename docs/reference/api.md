# API

There are two APIs:

| | Address | Use it for |
|---|---|---|
| **The dashboard's API** | `https://<dashboard>/api/v1` | Scripts and tools. One token, every server. **[Start here](#the-dashboards-operator-api).** |
| **The agent's API** | `/v2`, on each server | The dashboard and the [GitHub Action](../github-action.md) use it. Each change must be signed. |

The rest of this page, up to the dashboard's API, is about the agent.

## Conventions

- **Bodies** are JSON, 64 KB at most (2 MB for files and secrets). Unknown fields are refused.
- **Times** are RFC 3339 in UTC. Durations are in seconds, sizes in bytes.
- **`{ref}`** is a service: `project/service@environment`. Write the slash as `%2F`: `/v2/services/shop%2Fweb@production`. Without an environment, it is `production`.
- A request is cut after 10 seconds, except streams and file transfers.

## Authentication

| Class | For | What to send |
|---|---|---|
| `public` | `GET /v2/health`, `POST /v2/enroll` | Nothing |
| `read` | Every other `GET` | `Authorization: Bearer <token>` |
| `signed` | Every `POST`, `PUT`, `PATCH`, `DELETE` | A signature made with the deploy secret |

A read:

```bash
curl -H "Authorization: Bearer $(cat /etc/keelson/token)" \
  'http://127.0.0.1:7070/v2/deployments?project=shop&status=failed&limit=10'
```

An unknown address answers `401` too, so nobody can guess the routes.

`X-Keelson-Actor` (40 characters at most) puts a name in the audit log. It proves nothing.

### Signed requests

Compute the HMAC-SHA256 of these five lines, with the deploy secret as the key, in hexadecimal:

```
<unix timestamp>
<nonce>
<METHOD>
<path with its query, as sent>
<hex sha256 of the body>
```

Lines are joined by a line break, with none at the end. Send three headers:

| Header | Value |
|---|---|
| `X-Keelson-Timestamp` | The time. 5 minutes from the agent's clock at most. |
| `X-Keelson-Nonce` | 8 to 64 characters, never used twice. |
| `X-Keelson-Signature` | The result. |

```bash
# Deploy tag abc123 of shop/web in production.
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

It answers `202` with the deployment. Follow it with `GET /v2/deployments/{id}`.

- A signature works once. To try again, sign again with a new nonce.
- Every refusal is the same `401`. The reason is in the agent's log.
- With no body, use the hash of an empty text.
- For the two routes that receive a file (`artifacts/import`, `dashboard-backup`), the body is not signed. Its SHA-256 is, in the address.

### Mutual TLS

An agent that the dashboard calls also asks for a client certificate, over TLS 1.3. With `curl`, add `--cacert ca.crt --cert client.crt --key client.key`.

## Lists, retries and caching

**Lists** answer `{"items": [...], "next": "<cursor>"}`. For the next page, send `?cursor=<next>`. `limit` is 50 by default, 500 at most. No `next` means the last page.

**Retries.** Add `Idempotency-Key: <any text>` to a change. If you send the same key again within 24 hours, you get the first answer and nothing is done twice. Temporary failures (`409`, `429`, `5xx`) are not remembered, so a retry works.

**Caching.** Each `GET` has an `ETag`. Send it back as `If-None-Match`: if nothing changed, you get `304`.

## Errors

```json
{"error": "a sentence for a person", "code": "conflict", "reason": "", "issues": [], "hash": ""}
```

Rely on `code`, never on the sentence.

| `code` | Status | Meaning |
|---|---|---|
| `invalid` | 400, 405, 413 | The request or the file is wrong. `issues` says where. |
| `unauthorized` | 401 | The token, the signature or the certificate is missing or wrong. |
| `forbidden` | 403, 429 | Not allowed, or too many wrong codes. |
| `not_found` | 404 | It does not exist on this server. |
| `changed` | 409 | The file changed since you read it. `hash` is the new one. |
| `busy` | 409, 429 | Something else is running. Try again later. |
| `conflict` | 409 | Not possible in this state, or it needs `force`. |
| `unavailable` | 503, 507 | Docker, the proxy or a destination does not answer. `507`: the disk is full. |
| `internal` | 500 | The agent failed. See its log. |

## Streams

These answer live, as server-sent events. A `: ping` comes every 15 seconds. 32 can be open at once.

| Stream | What it sends |
|---|---|
| `GET /v2/services/{ref}/logs?tail=&since=&stream=&replica=&show=` | `log`: `{time, stream, line}`. The last 200 lines first. `show`: `output` (default), `visits` or `all`. A visit has the stream `visit`. With `visits` or `all`, a `show` event comes first: `{show, why}`, where `why` says why there are no visits. |
| `GET /v2/services/{ref}/stats/stream` | `stats`, once a second: processor, memory, network. |
| `GET /v2/deployments/{id}/events?after=` | `event`: `{seq, time, level, message, step}`. From the first line. |
| `GET /v2/events?after=&project=&service=&env=` | What changes on the server, below. |

They finish with `end`, or `error`.

### The server's event stream

`GET /v2/events` says **what changed**, not the new state: read the object again.

To continue after a cut, send `Last-Event-ID: <seq>` or `?after=<seq>`. `GET /v2/info` gives the current position. If you receive `resync`, you missed too much: read everything again.

| Event | `data` |
|---|---|
| `resync` | none |
| `deployment.created`, `.updated`, `.finished` | The deployment |
| `service.state` | `{state, previous, version}` |
| `environment.updated`, `environment.removed` | The environment, or `{project, name}` |
| `config.changed` | `{project, hash, source}`. No `project` for the server's file. |
| `secrets.changed` | `{scope, changed, removed}`, names only |
| `connection.changed` | `{name, deleted}` |
| `job.run` | The run |
| `proxy.drift` | `{in_sync}` |

## Configuration files

1. Read the file: `GET /v2/projects/{project}/config`. Keep its `hash`.
2. Change it with that hash as `base_hash`: `PUT` replaces the file (`content`), `PATCH` applies a list of `ops` and keeps comments.
3. If somebody changed it meanwhile, you get `409 changed`. Read it again.

- `applied_hash` is the version in force. It differs from `hash` when the file on disk is refused, and `error` says why.
- Removing a service or changing the proxy asks for `"force": true`.
- `POST .../config/validate` checks without saving.
- Older versions are under `.../config/versions`, and can be put back.

The server's own file works the same way, at `/v2/server/config`.

## All routes

How to [authenticate](#authentication) for `read` and `signed`.

### The server

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/health` | public | Liveness probe: `{"ok": true}`. |
| `GET /v2/info` | read | Name, version, API (`v2`), schema, `read_only`, labels, the hash of the server file, `last_event_seq`. |
| `GET /v2/system` | read | The machine, the engine, the build capacity and queue, what the agent keeps. |
| `GET /v2/system/health` | read | The machine's condition: open ports, databases exposed, updates, SSH, firewall, disk, memory. Each check has a `category` and a `status`: `ok`, `info`, `warn`, `critical` or `unknown`. |
| `GET /v2/system/disk` | read | What Docker keeps on the disk. `cleanup` lists the images that can be removed. |
| `POST /v2/system/cleanup` | signed | `{images, build_cache}`: removes unused images and cache, never a volume. `409` while a build runs. |
| `GET /v2/system/image-updates` | read | The running images and their updates. `untracked` is `pinned` or `unlisted` when none is looked for. |
| `GET /v2/system/images` | read | The running images and their known vulnerabilities, counted by severity: `found`, `fixable`, `accepted_fixable`. |
| `GET /v2/system/images/{id}` | read | One image and its vulnerabilities (2000 at most), with who accepted them. |
| `GET /v2/system/history?range=` | read | Load, memory and disk over `24h`, `7d` or `30d`, and `disk_forecast`: when the disk will be full. |
| `GET /v2/capabilities` | read | The capabilities (implemented and reserved) and the connection types. |
| `GET /v2/metrics` | read | Prometheus metrics ([Metrics](./metrics.md)). |
| `GET /v2/events` | read | The server's event stream (SSE, resumes with `Last-Event-ID`). |
| `POST /v2/enroll` | public | Redeem a one-time enrolment code for a dashboard's credentials. |
| `GET /v2/server/backups`, `POST /v2/server/backups` | read, signed | The backups of [the server itself](./databases.md#the-server-itself): schedule, last run, what the destinations hold. Back it up now (answers when it ended; `ok: false` says why it failed). |
| `PUT /v2/server/dashboard-backup?name=&sha256=&keep=` | signed | Stores an encrypted copy of a dashboard's data (gzip, 256 MB at most) in the server's destinations. The newest `keep` stay. |
| `POST /v2/server/backups/restore` | signed | `{backup, identity, apply?}`: says what a restore changes. With `apply`, does it. |
| `GET /v2/server/recovery-drill`, `POST /v2/server/recovery-drill` | read, signed | What would come back if the machine was lost, [tried for real](./databases.md#trying-it-before-you-need-it). To start one: `{identity}` (`202`). |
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
| `DELETE /v2/projects/{project}?volumes=keep\|delete` | signed | Stop the project's services, remove their containers and its file. `volumes` is required: data is never deleted by omission. `volumes_left` names those that could not be deleted because something else uses them. |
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
| `GET /v2/services/{ref}/logs/search?q=&level=&stream=&since=&until=&limit=` | read | Searches the current log and the past ones, newest first. `level` keeps that level and above. `limit`: 500, 2000 at most. `more` says that older lines may match. |
| `GET /v2/services/{ref}/logs/past` | read | The logs of past containers. |
| `GET /v2/services/{ref}/logs/past/{id}?q=&stream=&limit=` | read | The last lines of one of them. `limit`: 1000, 5000 at most. |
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
| `POST /v2/services/{ref}/deployments` | signed | Deploys. Body: one of `version`, `tag`, `digest`, `sha`. Optional: `branch`, `trigger`, `change_id`, `committed_at`. With `sha`, a `source`: `{url, token}`, or `{url, public: true}`. Answers `202`. |
| `POST /v2/deployments/{id}/cancel` | signed | Cancel a pending or running deployment. |
| `POST /v2/deployments/{id}/approve` | signed | Approves. `409` if the same person already did, or may not. |
| `POST /v2/deployments/{id}/reject` | signed | Reject one. |
| `POST /v2/deployments/{id}/retry` | signed | Deploy the same version again as a new deployment. |
| `POST /v2/services/{ref}/rollback` | signed | Roll back to the version served before the last deployment. |
| `POST /v2/services/{ref}/promote` | signed | `{"to": "<environment>"}`: deploy to another environment exactly what serves here, with no rebuild. |

See [Deployments](./deployments.md).

### Environments

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/projects/{project}/environments` | read | Declared environments, templates and generated instances. |
| `PUT /v2/projects/{project}/environments/{pr}` | signed | Creates or updates the preview of a pull request. Body `{template, services}`. |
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
| `GET /v2/server/postgres` | read | The platform's shared PostgreSQL: its state, managed databases and upgrade. |
| `POST /v2/server/postgres/update` | signed | [Update it](./databases.md#updating-it) to the latest release of its version (`202`). |
| `GET /v2/server/mysql` | read | The platform's shared MySQL: its state, managed databases and update. |
| `POST /v2/server/mysql/update` | signed | Update it, as PostgreSQL. |
| `POST /v2/server/postgres/upgrade` | signed | [Upgrade it](./databases.md#upgrading-it) to a newer major version, or only try (`202`). |
| `POST /v2/server/postgres/revert` | signed | Go back to the data from before the upgrade. |
| `DELETE /v2/server/postgres/previous` | signed | Delete those data. |
| `GET /v2/proofs` | read | The latest proofs: keys that opened a backup, restore tests, alerts delivered. |

The secret key of a restore is never stored. See [Databases](./databases.md).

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
| `POST /v2/connections/{type}/{name}/test` | signed | Test the connection without changing it: a `telegram`, `slack_webhook` or `smtp` one sends a test message, an `s3` one writes, reads and deletes a small file. |

See [Scopes](./environment.md#scopes) and [Connections](./connections.md).

### Routes, proxy, observed

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/server/proxy` | read | The reverse proxy: routes, drift, the generated configuration. `503` on a server with no proxy. |
| `GET /v2/server/proxy/status` | read | Whether the server can serve domains. Works without a proxy. |
| `POST /v2/server/proxy/enable` | signed | [Starts the proxy](./proxy.md#enable-the-proxy). Changes nothing if it is already there. |
| `GET /v2/projects/{project}/routes` | read | The routes of a project, per environment. |
| `GET /v2/server/observed` | read | Containers Keelson shows and does not manage. |
| `POST /v2/server/observed/{container}/adopt` | signed | [Adopts a container](./deployments.md#adopting-a-running-container). Nothing is restarted. |

See [Proxy](./proxy.md).

### Notifications, activity

| Route | Auth | Summary |
|---|---|---|
| `GET /v2/notifications/history` | read | The notifications raised and how their delivery ended, newest first. |
| `POST /v2/notifications/server` | signed | Asks this server to say that another one, `{server, state, since}`, is `unreachable` or `recovered`. |
| `POST /v2/notifications/site` | signed | Asks this server to say that a site, `{host, service, server, state, since, outcome, status}`, is `unreachable` or `recovered` for visitors. |
| `POST /v2/sites/visit` | signed | Visits up to 20 `hosts` over HTTPS, as a visitor would, and says how each answered. Public addresses only. |
| `POST /v2/notifications/test` | signed | Send a test notification on every channel. |
| `GET /v2/audit?project=&actor=&since=` | read | The audit log: every write the agent acted on, newest first. |
| `GET /v2/delivery?project=&service=&env=&days=` | read | Delivery performance ([Delivery](./delivery.md)). |

### Artifacts between servers

| Route | Auth | Summary |
|---|---|---|
| `POST /v2/artifacts/export` | signed | Sends an image or a version of a static service, as a tar. Body `{project, service, env, version, kind}`. The SHA-256 is in `X-Keelson-Sha256`. |
| `PUT /v2/artifacts/import?project=&service=&env=&version=&kind=&sha256=` | signed | Receives one, 8 GB at most. |

Used to [build on another server](../build-on.md).

## The dashboard's operator API

Use this one for your scripts. The [MCP server](../mcp.md) uses it too.

```bash
curl -H "Authorization: Bearer $KST" https://keelson.example.com/api/v1/servers

curl -H "Authorization: Bearer $KST" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: deploy-abc123' -d '{"tag":"abc123"}' \
  'https://keelson.example.com/api/v1/servers/SERVER_ID/services/shop%2Fweb@production/deployments'
```

### Tokens

Create one in *Settings, API tokens*. It starts with `kst_`, is shown once, and ends after 30 days by default (365 at most).

| Scope | Allows |
|---|---|
| `read` | Looking at everything. |
| `deploy` | Also deploying, rolling back, approving, starting and stopping, running jobs, backups and previews. |
| `config` | Also editing files and secrets, deleting a project, adopting a container, copying a database. |

You can limit a token to some servers, and a `read` or `deploy` token to some projects. **Do so for a CI job.** It then gets `403` for what belongs to the server, and `404` for other projects.

| Status | Meaning |
|---|---|
| `401` | The token is wrong, expired or revoked. |
| `403` | It may not do this. |
| `429` | Too many failures. Wait `Retry-After` seconds. |
| `502` | The agent has a problem that is not yours. |

### Routes for one server

They are the agent's routes, with `/api/v1/servers/{server}` instead of `/v2`. The bodies and answers are the same, and the dashboard signs for you.

- `{server}` is the `id` from `GET /api/v1/servers`.
- In `{ref}`, the environment is required.
- The logs of a service and the events of a deployment come as one JSON answer: `{"lines": [...], "truncated": false}` (1000 lines at most) and `{"events": [...], "truncated": false}` (500 at most).
- `/events`, `/stats/stream` and `/metrics` are not available.
- A body is 1 MB at most.

### Routes for all servers

| Route | Answer |
|---|---|
| `GET /api/v1/servers` | The servers. `can_deploy` is about your token. |
| `GET /api/v1/servers/{server}` | One server: system, projects, proxy, other containers. |
| `GET /api/v1/projects` | `{projects, unreachable}` |
| `GET /api/v1/deployments?project=&service=&env=&status=&limit=` | `{deployments, unreachable}`. `limit`: 50, 200 at most. |
| `GET /api/v1/audit?limit=` | The dashboard's audit log. Not for a token limited to some servers. |
| `GET /api/v1/handoffs?server=&project=&service=&env=&status=&limit=` | The builds made on another server. |
| `GET /api/v1/handoffs/{id}` | One of them. |
| `POST /api/v1/servers/{server}/handoffs/{id}/cancel` | Stops one. `{server}` is the one that runs the service. |

They need the `read` scope, except the last one (`deploy`). `unreachable` lists the servers that did not answer.

### Deploying a commit built on another server

For a service with [`build.on`](../build-on.md), a request with a `sha` answers `202` and a **handoff**, not a deployment:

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

| `status` | Meaning |
|---|---|
| `waiting` | Another commit is being built. Only the newest one waits. |
| `building` | The log is that of `builder.deployment_id`, on the builder. |
| `transferring` | The image is on its way. |
| `deploying` | The server that runs the service was asked to deploy. |
| `done` | It has the deployment: follow `serving.deployment_id`. |
| `failed`, `cancelled` | What serves has not changed. `error` says why. |

- Asking again for the same commit gives the same handoff.
- You can cancel until `deploying`. After that, cancel the deployment (`409`).
- `409` or `503` at once means that the builder cannot build: no deploy secret, read-only or not answering.
- The last 200 are kept.
