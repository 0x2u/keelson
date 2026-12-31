# Known limits

What Keelson does not do, and what has not been tested. What an update may change is in [Versions and compatibility](./stability.md).

## The main ones

- **Docker only.** No Kubernetes, Nomad or Swarm. Docker Compose files are not accepted.
- **One service, one server.** [Replicas](./reference/deployments.md#replicas) run on the same server. Nothing moves to another one by itself.
- **PostgreSQL, MySQL and SQLite only.** No MongoDB or MariaDB, and a MySQL has to be the one Keelson runs. [Redis](./reference/databases.md#redis) is saved through its volume. You can back up the files of any volume, but copying the files of a running database is not a backup.
- **Node.js, Bun, Python, Go, PHP and static sites build without a Dockerfile.** [Which ones](./reference/builds.md#what-is-recognised). Anything else needs one.
- **No system updates from the dashboard.** It tells you when some are waiting, with the command to run. It can [restart the server](./reference/servers.md#restarting-a-server).
- **Three roles.** No custom roles, no groups, no rights per environment. Single sign-on is OpenID Connect only.
- **One maintainer.** Fixes go in the latest version only.

## What has been tested

| | Tested for real | Not tested for real |
|---|---|---|
| **Systems** | Debian 12 and 13, on amd64 and arm64 | Other distributions. SELinux in enforcing mode, rootless Docker and Podman are not supported. |
| **Deployments** | Push to deploy, builds on another server, rollback, previews from a real pull request | Automatic image updates on a real server |
| **Updates** | One-click update of the dashboard, on Debian | One-click update of an agent |
| **Restarts** | | A planned restart of a server |
| **Certificates** | A Let's Encrypt certificate and its renewal | Its renewal after a restart of the server |
| **Alerts** | Telegram | Slack and mail servers |
| **Backups** | PostgreSQL 16, and S3 with MinIO and Cloudflare R2 | S3 at AWS, Backblaze or Scaleway |
| **Sign-in** | Password, authenticator app | A physical security key, single sign-on with each provider |
| **Servers** | Agents that call the dashboard, and certificates on both sides | A private network, a Cloudflare Tunnel, SSH or `sudo` with a password |
| **Metrics** | Prometheus | Mimir, VictoriaMetrics, Thanos |

"Not tested for real" means covered by automated tests, but not yet seen working on a real server. [Tell us](https://github.com/0x2u/keelson/issues) if you try one.

## Deployments

- A rollback brings back the image, not the database. A migration is not undone: put a `backup` step before it. [Trying it on a copy first](./reference/deployments.md#trying-a-migration-first) avoids most of the need.
- One deployment of a service runs at a time. By default a new one replaces the one that waits (`concurrency.cancel_pending: false` queues up to 10).
- A canary follows fixed steps. You cannot pause it or finish it early.
- A page left open during a deployment may ask for files of the old version, which are gone.
- A service without a health check only has to stay up for about 10 seconds to count as healthy.
- Every service of a preview uses the same version. Its database starts empty: production is never copied into it.

## Builds

- No BuildKit features (`RUN --mount`), except when you set `platform`. Such a build has no memory or CPU limit.
- No build secrets. Build variables end up in the image.
- A large Next.js build can need several GiB of memory. Set `build.memory`.
- A build with `network: host` can reach everything the server reaches. Use it only for code you trust.
- `build.on` applies to commits only, and not to previews. [Building on another server](./build-on.md).
- The build cache is only cleaned when `platform.retention.build_cache` is set.
- A script is recognised in Python, in Node.js with a `package.json`, and in Go. A script in PHP is not. For another language, write a Dockerfile and use it in a [job](./reference/jobs.md#a-script-of-your-repository).
- A job is built on the server that runs it: it has no `build.on`.
- A job keeps none of the files it writes, from one run to the next. Send them somewhere, or write in a database.
- The files a program writes are found in the usual places only. Check *Files to keep* when you create a project: a file that is not named there is lost at the next deployment.
- A new project reads the repository down to two folders, and six packages at most. In a monorepo with npm, yarn or Bun and no Turborepo, the packages a service imports are not built before it: add them to `build_command`.

## Databases and backups

- By default, backups stay on the same disk. **Add an S3 destination.**
- A dump holds no roles or grants. Restoring over a live database drops the grants on its tables.
- A restore test compares numbers of rows, not their content.
- There is one managed PostgreSQL and one managed MySQL per server. [Upgrading it](./reference/databases.md#upgrading-it) moves all the PostgreSQL databases at once, and they do not answer while they are copied. MySQL stays at 8.4.
- Removing a database from a project's file does not delete it from the server.
- SQLite files and volumes are restored in place only, with their services stopped.
- A clone stays on the same server and engine.
- **Never backed up by itself:** files mounted from the host, and the dashboard unless you turn on [its copies](./hosting.md#what-to-back-up).

## Alerts

- An agent cannot report its own death. With two servers or more, [another one does](./reference/notifications.md#a-server-that-is-gone). With one, use the heartbeat.
- An event that happens while the agent is stopped is never sent.
- The disk forecast expects steady growth. A sudden rise is reported by `disk.high`.
- Hiding an alarm in the dashboard does not stop the messages.
- Mail is plain text, and one refused address stops the whole message.
- Statistics are kept for 24 hours by default. For longer, use [Prometheus](./reference/metrics.md).
- The end date of a certificate is checked on the server. If a CDN is in front, you are not warned before its own certificate ends, only once [visitors cannot reach the site](./reference/notifications.md#a-site-visitors-cannot-reach).
- Sites are visited by your other servers or by the dashboard. With everything on one machine, a port closed to the outside is not seen, and nothing is visited while the dashboard is off.

## Security

- The agent controls Docker, which amounts to root on the server. [Security model](./reference/security.md).
- The password in front of a site is basic: one list per route, no sign-out, no second factor.
- The projects created before 1.0 share one Docker network until you [give each its own](./reference/deployments.md#a-network-of-its-own).
- The image scan does not read Java archives. It does not stop a version that already runs.
- Changing a server's credentials does not change the master key or the secrets of your connections.
- An API token cannot be limited to one service or one environment.
- The history of changes stays on each server. It is not sent elsewhere.
- Releases are downloaded over https and are not signed.
- When the disk is full, the agent refuses changes (`507`).

## GitHub

- Only github.com. GitHub Enterprise Server is not supported.
- Many previews at once have not been tested.

## Interface

- Some settings are only in a file, such as the proxy's certificates and the allowed addresses.
- On a phone, some tables scroll sideways.
- Uninstalling an agent that calls the dashboard is a command to run on its server.

## Planned features

The file format reserves these names. Using one is refused with a clear message. `keelson-agent capabilities` lists them all.

| Where | Reserved |
|---|---|
| Databases | `mariadb`, `mongodb`, `redis`, `clickhouse` |
| Services | kind `process`; keys `extends`, `needs` |
| Runtimes | `kubernetes`, `nomad` |
| Sources | `gitlab`, `gitea`, `forgejo`, `git`, `upload` |
| Triggers | `schedule`, `webhook`, `poll` |
| Publishing | everything but `local`: registries, npm, PyPI, crates, Maven, NuGet, RubyGems, Cloudflare Pages and Workers, S3, rsync, GitHub releases, git tags, browser and mobile stores, webhooks |
| Steps | `if`, `needs`, `parallel`, `runs_on` |
| Recipes | `matrix`, `cache`, `artifacts`, `tests`, `report`, `window` |
| Routes | `dns`, `tcp`, `access.oidc` |
| Other | `resources.gpu`, `server.targets`, `platform.events`, `project.owner`, a heartbeat health probe |
