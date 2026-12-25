# The agent

The agent is a single static Go binary, `keelson-agent`, that runs on every managed server. It talks to the local Docker engine and keeps its own configuration. It deploys, health-gates and rolls back, runs scheduled jobs and backups, and sends its own alerts. It does not need the dashboard to do any of this.

## Commands

| Command | Purpose |
|---|---|
| `keelson-agent run [flags]` | Run the agent: deploy what the configuration describes and serve the [HTTP API](./api.md). `--relay-file` also dials out to a dashboard ([relay](./relay.md)). |
| `keelson-agent config validate [--config-dir DIR] [--format text\|json\|github] [--strict]` | Check the configuration files offline, with the file and line of each problem. `--strict` makes a warning fail too. `github` prints workflow annotations. |
| `keelson-agent config show [--config-dir DIR] [--format yaml\|json]` | Print what the configuration makes this server run: every service of every environment, with the environment's changes applied. |
| `keelson-agent capabilities [--format text\|json]` | What the schema can express and what this agent runs (`I`) or only reserves (`R`), and the connection types. `json` is the body of `GET /v2/capabilities`. |
| `keelson-agent doctor [flags]` | Look at this machine the way the agent will find it. |
| `keelson-agent notify-test [--config-dir DIR] [--data-dir DIR]` | Send a test message on every notification channel of the server file ([Notifications](./notifications.md)). |
| `keelson-agent connect [CONNECTION-STRING]` | Connect a computer to a dashboard as a build machine; no port is opened ([relay](./relay.md)). |
| `keelson-agent ps [-a]`, `logs [-f] [-n N] NAME`, `stats NAME` | Local CLI over the Docker engine; no token needed. |
| `keelson-agent install`, `enroll-code`, `uninstall` | Set the agent up on a server, pair it with a dashboard, remove it ([Servers](./servers.md)). |
| `keelson-agent sync-host` | (root; started by systemd units) After a [credential rotation](./servers.md#rotating-a-servers-credentials), write the new token, deploy secret and connection credential to `/etc/keelson`; [renew the server certificate](./servers.md#certificate-renewal) when it ends within 90 days. Safe to run by hand. |
| `keelson-agent apply-update` | (root; started by a systemd unit, not by hand) Install the binary the agent received from the dashboard ([Updating from the dashboard](#updating-from-the-dashboard)). |
| `keelson-agent version` | Print the version. |

`keelson-agent COMMAND -h` lists the flags of a command. Deploys, rollbacks and edits go through the API, not the CLI: with the agent running, use the dashboard, [the API](./api.md) or the [GitHub Action](../github-action.md). Changes to the configuration files, by hand or through the API, are picked up without a restart.

## Running it

```bash
openssl rand -hex 32 > token && chmod 600 token
openssl rand -hex 32 > deploy-secret && chmod 600 deploy-secret
mkdir -p config/projects.d && printf 'schema: 2\nkind: server\n' > config/server.yaml
keelson-agent run --token-file token --deploy-secret-file deploy-secret \
  --config-dir ./config --data-dir ./data      # listens on 127.0.0.1:7070
curl -H "Authorization: Bearer $(cat token)" http://127.0.0.1:7070/v2/info
```

On a real server, `keelson-agent install` does all of this ([Servers](./servers.md)). To build the binary from source, see [Development](../development.md).

### `run` flags

Every flag has an environment variable; a flag wins.

| Flag | Environment | Default | Meaning |
|---|---|---|---|
| `--listen` | `KEELSON_LISTEN` | `127.0.0.1:7070` | Address to listen on. `--listen=""` turns the listener off (needs `--relay-file`). |
| `--token-file` | `KEELSON_TOKEN_FILE` or `KEELSON_TOKEN` | none | The API token for reads, at least 32 characters. A file is preferred: environment variables show in process listings. |
| `--deploy-secret-file` | `KEELSON_DEPLOY_SECRET_FILE` or `KEELSON_DEPLOY_SECRET` | none | The HMAC secret that signs writes, at least 32 characters and different from the token. |
| `--config-dir` | `KEELSON_CONFIG_DIR` | `/etc/keelson/config` | Holds `server.yaml` and `projects.d/<project>.yaml` ([Configuration](./configuration.md)). |
| `--data-dir` | `KEELSON_DATA_DIR` | `/var/lib/keelson` | The agent's database, secrets, versions. |
| `--docker-socket` | `KEELSON_DOCKER_SOCKET` | `/var/run/docker.sock` | The engine's socket. When it does not exist, the one `$DOCKER_HOST` (`unix://...`) or Docker Desktop names. |
| `--tls-cert`, `--tls-key` | `KEELSON_TLS_CERT`, `KEELSON_TLS_KEY` | none | Serve TLS; set together. |
| `--tls-client-ca` | `KEELSON_TLS_CLIENT_CA` | none | CA (PEM) that must have signed client certificates: mutual TLS, TLS 1.3 only. Needs the two above. |
| `--allow-insecure-http` | none | off | Allow a non-loopback `--listen` without TLS. |
| `--enroll-dir` | `KEELSON_ENROLL_DIR` | `/etc/keelson/enroll` | Pending enrolment codes. Enrolment is on whenever mutual TLS is, unless this is empty ([Servers](./servers.md#enrolling-the-dashboard-with-a-one-time-code)). |
| `--relay-file` | `KEELSON_RELAY_FILE` | none | The `relay.json` of a server that connects out: also serve the dashboard over an outbound connection ([relay](./relay.md)). |
| `--update-unit` | `KEELSON_UPDATE_UNIT` | `/etc/systemd/system/keelson-agent-update.path` | The host updater's path unit. The agent offers to update itself (`GET`/`PUT /v2/server/update`) only when this file exists; empty turns it off. |

Limits that protect the API:

- Plain HTTP is refused on a non-loopback address unless you pass `--allow-insecure-http`.
- The listener has a ten-second TLS handshake deadline and a cap of 256 connections, so idle sockets cannot starve the API.
- At most 32 log, stats and event streams run at the same time; more get `429`.
- The agent takes an exclusive lock on the data directory: two agents on one directory would not see each other's deployments.
- A secret file readable by other users is accepted with a warning in the log; `chmod 600` it.
- On a full disk a signed request answers `507`. The replay table is written before anything runs, so every deploy, rollback and edit fails there. Free space on the server and retry.

The systemd unit `install` writes has `TimeoutStopSec=180` because the agent's own drain (deployments, backups, jobs) can take about 150 seconds after `SIGTERM`.

### The data directory

`--data-dir` holds `agent.db` (deployments and their events, what serves, environments, the audit log, configuration versions, replay protection and idempotency records, availability, stats), a daily copy of it under `snapshots/`, `agent.lock`, the write-only secrets and connection secrets (`secrets/` and `connections/`, files of mode `0600`), `credentials.json` (mode `0600`, after a [rotation](./servers.md#rotating-a-servers-credentials): the values in force, which win over the files the agent was started with; damaged, the agent does not start), backups and staging directories. [Deployments](./deployments.md) describes what is kept and for how long (`platform.retention`).

The `update/` directory under it belongs to the agent's account and holds what an [update from the dashboard](#updating-from-the-dashboard) passes to the host: `agent.new` (the received binary), `request.json`, `status.json` and `update.log`.

## Updating from the dashboard

The agent runs as an unprivileged account and cannot replace its own binary. Since v0.7.0 `keelson-agent install` (a direct install, a connected one and `--upgrade`) also sets up a small host updater, so that the dashboard can update the agent in one click, for servers it reaches directly and for servers that connect out, with the same automatic return to the previous version as `install --upgrade`.

**A server's first update to v0.7.0 still needs the old way**: `install --upgrade` run on the server (for a connected server, the one-line command the dashboard shows), or the dashboard's SSH wizard for a directly reached one. That installs the updater; every later update needs no command. Until then `GET /v2/server/update` answers `available: false` and a `PUT` is refused with `409`.

The pieces:

| What | Where | Who |
|---|---|---|
| `keelson-agent-update.path` | `/etc/systemd/system/` | root. Watches `/var/lib/keelson/update/request.json` (`PathExists`) and starts the service. |
| `keelson-agent-update.service` | `/etc/systemd/system/` | root, `Type=oneshot`, `TimeoutStartSec=20min`. Runs `/usr/local/bin/keelson-agent apply-update`. |
| `agent.new`, `request.json` | `<data-dir>/update/` (mode `0750`, owned by `keelson`) | written by the agent. |
| `status.json` | same, mode `0644` | written by `apply-update`: `state` (`running`, `done`, `failed`, `rolled_back`), `phase` (`verifying`, `installing`, `starting`, `rolling-back`, `done`), `from`, `to`, `message`, `started_at`, `finished_at`. It is what `GET /v2/server/update` returns, besides `available`. |
| `update.log` | same, mode `0640`, `root:keelson` | the progress of the install the update ran. Replaced by each update. |

The flow. The dashboard sends `PUT /v2/server/update?version=vX.Y.Z&sha256=<hex>` with the release binary for the server's platform as the raw body, signed like every write (the signature covers the query; the body is streamed, at most 128 MiB). The agent writes it to `agent.new`, and refuses it, leaving nothing behind, when its SHA-256 differs from the query's, when `version` is not a plain `vMAJOR.MINOR.PATCH` newer than the one that runs (a running version that is not a release number, such as `dev`, accepts any release), when the file is not a Linux ELF executable for this machine's architecture, when the host updater is not installed (`409`), or when an update is already running (`409`). Then it writes `request.json` atomically and answers `state: running`. The agent restarts during the update and may not answer for a while; the dashboard follows `status.json` once it does.

What the root part (`apply-update`) checks and does, treating everything in `update/` as written by an untrusted account:

1. Takes a lock outside that directory, reads `request.json` without following a link and with a size cap, and **deletes it first**: an update that fails must not be started again by the path unit. A request that is a link, too large or malformed is removed and reported as `failed`.
2. Asks the installed binary for its version and refuses a request that is not newer (`failed`).
3. Copies `agent.new` to a root-owned executable next to `/usr/local/bin/keelson-agent`, hashing it on the way: the digest must be the one requested. Nothing is ever run from the agent's directory; only that copy is.
4. Runs `<copy> version`: it must print the requested version.
5. Runs `<copy> install --upgrade`: the new version's own install, which refreshes the units, restarts the agent, waits for it to answer, and puts the previous binary, unit, settings and database copy back when it does not. Its standard output (the connection bundle of a direct server, which holds secrets) is discarded; only its progress goes to `update.log`.
6. Records the end in `status.json`: `done`; `rolled_back` when the install returned to the previous version (exit status `75`); `failed` for anything else, with a message that says what to do. The staged and temporary binaries are removed in every case. `apply-update` itself exits `0` once the outcome is recorded.

`install --upgrade` exits with status `75` when the new version did not come up and the previous one was put back, and with `1` for any other failure. `uninstall` stops and removes the updater's units and any request it had not run; `--purge` removes the rest with the data directory.

## Read-only API routes

`GET /v2/health` is public and answers `{"ok": true}`. Every other route, and the deploy secret, are described in [API](./api.md).

## config validate and config show

`config validate` reads `server.yaml` and `projects.d` the way the agent loads them and checks the whole (privileges, certificates, hostnames two projects would answer on). It needs no running agent, no secret and no Docker. A running agent picks up a changed file within seconds; one that is invalid is refused and the agent keeps running the last good version.

```bash
keelson-agent config validate --config-dir ./config --strict
keelson-agent config validate --format github      # ::error file=...,line=...::message annotations for a CI job
keelson-agent config show --format json | jq '.'
```

`--format json` prints `{"valid": bool, "issues": [{file, line, severity, code, message...}]}`.

## doctor

`doctor` changes nothing and needs no running agent. It prints `ok`, `WARN` or `FAIL` for each of:

- the Docker engine (answers, version, platform),
- the configuration (the problems with file and line),
- every connection a project uses (its secrets are set) and the notification channels,
- the privileges the files ask for against `platform.allow`,
- the deploy secret (present, long enough, not readable by everybody),
- the data directory (writable, the database readable and not from a newer schema) and the disk it is on, and the disk of Docker's data,
- Caddy's admin API, when the server file configures the proxy,
- for a server that connects out, the way to the dashboard.

It ends with `N ok, N warnings, N failures`. Flags: `--config-dir`, `--data-dir`, `--deploy-secret-file` (default `/etc/keelson/deploy-secret` when it exists), `--relay-file` (default `/etc/keelson/relay.json` when it exists), `--docker-socket`. It writes and removes one empty file in the data directory to prove it is writable.

## ps, logs, stats

Plain views over the local engine, for a person on the server; they need no token and no running agent.

```bash
keelson-agent ps -a                  # ID NAME IMAGE STATE STATUS
keelson-agent logs -f -n 200 shop-web
keelson-agent stats shop-web         # CPU, memory and memory percent, until Ctrl-C
```

Container names follow the service: `<project>-<service>` in production and `<project>-<service>-<environment>` elsewhere.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success. For `config validate`, warnings do not change that unless `--strict`. |
| `1` | Failure: an invalid configuration (`config validate`, `config show`), a failed check (`doctor`), a failed channel (`notify-test`), a failed install or uninstall (an uninstall that removed the agent but had a failing step still exits `1`), any other error. |
| `2` | Usage error, or a configuration directory that cannot be read. |
| `75` | `install` (and `install --upgrade`) only: the new version did not come up and the previous one was put back. `apply-update` reports it as `rolled_back`. |
| `78` | `run` only: the dashboard will not take this machine back (it was removed there, or another process connected with its credential). The installed unit does not restart on it (`RestartPreventExitStatus=78`). See [relay](./relay.md). |

Errors go to standard error as `error: ...`. `install --host` and `uninstall` print JSON on standard output and progress on standard error.
