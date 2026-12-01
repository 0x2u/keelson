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

Limits that protect the API:

- Plain HTTP is refused on a non-loopback address unless you pass `--allow-insecure-http`.
- The listener has a ten-second TLS handshake deadline and a cap of 256 connections, so idle sockets cannot starve the API.
- At most 32 log, stats and event streams run at the same time; more get `429`.
- The agent takes an exclusive lock on the data directory: two agents on one directory would not see each other's deployments.
- A secret file readable by other users is accepted with a warning in the log; `chmod 600` it.
- On a full disk a signed request answers `507`. The replay table is written before anything runs, so every deploy, rollback and edit fails there. Free space on the server and retry.

The systemd unit `install` writes has `TimeoutStopSec=180` because the agent's own drain (deployments, backups, jobs) can take about 150 seconds after `SIGTERM`.

### The data directory

`--data-dir` holds `agent.db` (deployments and their events, what serves, environments, the audit log, configuration versions, replay protection and idempotency records, availability, stats), a daily copy of it under `snapshots/`, `agent.lock`, the write-only secrets and connection secrets (`secrets/` and `connections/`, files of mode `0600`), backups and staging directories. [Deployments](./deployments.md) describes what is kept and for how long (`platform.retention`).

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
| `78` | `run` only: the dashboard will not take this machine back (it was removed there, or another process connected with its credential). The installed unit does not restart on it (`RestartPreventExitStatus=78`). See [relay](./relay.md). |

Errors go to standard error as `error: ...`. `install --host` and `uninstall` print JSON on standard output and progress on standard error.
