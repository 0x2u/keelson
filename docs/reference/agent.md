# The agent

`keelson-agent` is the program that runs on each server. It deploys, checks, rolls back, runs jobs and backups, and sends alerts. It does not need the dashboard for that.

## Useful commands

On a server:

```bash
sudo keelson-agent doctor                      # is everything in order?
keelson-agent ps -a                            # the containers
keelson-agent logs -f -n 200 shop-web          # the log of one
keelson-agent stats shop-web                   # its CPU and memory
keelson-agent config validate                  # are the files valid?
journalctl -u keelson-agent -n 100             # the agent's own log
```

A container is named `<project>-<service>`, or `<project>-<service>-<environment>` outside production.

## All commands

| Command | What it does |
|---|---|
| `run` | Runs the agent. systemd does it for you. |
| `config validate` | Checks the files, and gives the line of each problem. `--strict` refuses warnings too. `--format text\|json\|github`. |
| `config show` | What the files make this server run. `--format yaml\|json`. |
| `doctor` | Checks this machine and changes nothing: Docker, files, connections, rights, disk, proxy, link to the dashboard. |
| `notify-test` | Sends a test message on every channel. |
| `capabilities` | What this version supports. |
| `ps`, `logs`, `stats` | The containers. |
| `install`, `enroll-code`, `uninstall` | See [Servers](./servers.md). |
| `connect` | Makes a computer a [build machine](./relay.md#a-computer-that-connects-out-keelson-agent-connect). |
| `sync-host`, `apply-update` | Started by systemd, for [rotations](./servers.md#rotating-a-servers-credentials) and [updates](./servers.md#updating-an-agent). |
| `version` | Its version. |

`keelson-agent COMMAND -h` lists the options. To deploy or roll back, use the dashboard, the [API](./api.md) or the [GitHub Action](../github-action.md).

Files changed by hand apply in a few seconds, with no restart. An invalid one is refused, and the agent keeps the last good one.

## Run it by hand

To try it without installing:

```bash
openssl rand -hex 32 > token && chmod 600 token
openssl rand -hex 32 > deploy-secret && chmod 600 deploy-secret
mkdir -p config/projects.d && printf 'schema: 2\nkind: server\n' > config/server.yaml
keelson-agent run --token-file token --deploy-secret-file deploy-secret \
  --config-dir ./config --data-dir ./data
curl -H "Authorization: Bearer $(cat token)" http://127.0.0.1:7070/v2/info
```

### `run` flags

| Flag | Environment | Default | Meaning |
|---|---|---|---|
| `--listen` | `KEELSON_LISTEN` | `127.0.0.1:7070` | Where it listens. Empty: nowhere (needs `--relay-file`). |
| `--token-file` | `KEELSON_TOKEN_FILE`, `KEELSON_TOKEN` | none | The token for reads, 32 characters at least. |
| `--deploy-secret-file` | `KEELSON_DEPLOY_SECRET_FILE`, `KEELSON_DEPLOY_SECRET` | none | The secret for writes, 32 characters at least, different from the token. |
| `--config-dir` | `KEELSON_CONFIG_DIR` | `/etc/keelson/config` | [The files](./configuration.md). |
| `--data-dir` | `KEELSON_DATA_DIR` | `/var/lib/keelson` | The data. |
| `--docker-socket` | `KEELSON_DOCKER_SOCKET` | `/var/run/docker.sock` | |
| `--tls-cert`, `--tls-key` | `KEELSON_TLS_CERT`, `KEELSON_TLS_KEY` | none | Serve HTTPS. |
| `--tls-client-ca` | `KEELSON_TLS_CLIENT_CA` | none | Ask for a client certificate too. |
| `--allow-insecure-http` | | off | Allow HTTP on another address than this machine. |
| `--enroll-dir` | `KEELSON_ENROLL_DIR` | `/etc/keelson/enroll` | The one-time codes. Empty: off. |
| `--relay-file` | `KEELSON_RELAY_FILE` | none | Call the dashboard ([how](./relay.md)). |
| `--update-unit` | `KEELSON_UPDATE_UNIT` | `/etc/systemd/system/keelson-agent-update.path` | Allows updates from the dashboard. Empty: off. |
| `--restart-unit` | `KEELSON_RESTART_UNIT` | `/etc/systemd/system/keelson-agent-restart.path` | Allows [restarts of the server](./servers.md#restarting-a-server) from the dashboard. Empty: off. |

A flag wins over its variable. Prefer files to variables for secrets.

## The data directory

`/var/lib/keelson` holds:

| | |
|---|---|
| `agent.db`, `snapshots/` | The history, and a daily copy of it |
| `secrets/`, `connections/`, `postgres/`, `mysql/` | Secrets |
| `credentials.json` | The credentials after a rotation. They win over the ones in `/etc/keelson`. |
| `sites/` | The files of `static` and `files` services |
| `logs/` | Logs of past containers |
| `backups/`, `backup-staging/` | Local backups, and work in progress |
| `update/` | The last update and its log |

One agent only can use it at a time.

## Limits

- 256 connections, and 32 live streams (logs, statistics, events).
- **On a full disk, every change fails** with `507`. Free some space and try again.
- Stopping can take up to 3 minutes: it finishes the deployment or the backup in progress.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | It worked. |
| `1` | It failed. |
| `2` | Wrong usage, or a folder that cannot be read. |
| `75` | `install`: the new version did not start, and the previous one is back. |
| `78` | `run`: the dashboard no longer accepts this machine. systemd does not restart it. |

Errors go to standard error. `install --host` and `uninstall` print JSON.
