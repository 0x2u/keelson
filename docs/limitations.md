# Limitations

Keelson has one maintainer. This page lists what it does not do, what is reserved in the schema but not run, what has not been tested on real servers, and the rough edges that are known. What a release may change is on [Stability](./stability.md).

## What Keelson does not do

- It manages Docker hosts only. There is no Kubernetes, Nomad or Swarm support, and one agent manages one Docker host.
- There is no catalogue of one-click applications, and Docker Compose files are not accepted as input.
- [Accounts](./accounts.md) have three roles and a list of projects. There are no custom roles, no rights per environment, no groups, and API tokens belong to the dashboard, not to an account. Single sign-on is OpenID Connect only (no SAML, no SCIM), creates no account, and does not end open sessions when the provider closes an account.
- Databases are PostgreSQL and SQLite; the files of any volume can be backed up too. There is no driver for MySQL, MongoDB or Redis, and copying the files of a running database server is not a backup of it.
- Build presets exist for Next.js, Node.js, Vite and static sites. Any other stack needs a Dockerfile.
- Business notifications (a new order, a new review) are the application's job, not Keelson's.
- The reverse proxy is Caddy. There is no other driver.

## Reserved: in the schema, not run

The schema keeps the names of what is planned, so a file written today does not clash with it later. The validator refuses them with a message that says they are reserved. `keelson-agent capabilities` lists every entry with `I` (implemented) or `R` (reserved); the reserved ones are:

| Family | Reserved |
|---|---|
| Database engines | `mysql`, `mariadb`, `mongodb`, `redis`, `clickhouse` |
| Service kinds | `process` (a systemd unit or a process started by hand) |
| Runtimes | `kubernetes`, `nomad` |
| Source providers | `gitlab`, `gitea`, `forgejo`, `git` (polled), `upload` |
| Triggers | `schedule`, `webhook` and `poll` as triggers of a service |
| Publish targets | everything but `local`: registries, npm, PyPI, crates, Maven, NuGet, RubyGems, Cloudflare Pages and Workers, S3, rsync, GitHub releases, git tags, Chrome, Edge and Firefox stores, Play Store, TestFlight, webhooks |
| Steps | `if`, `needs`, `parallel`, `runs_on` |
| Recipes | `matrix`, `cache`, `artifacts`, `tests`, `report`, `window` |
| Services | `extends`, `needs` |
| Routes | `dns`, `tcp`; `access.oidc` |
| Other | `resources.gpu`, `server.targets`, `platform.events`, `project.owner`, a heartbeat health probe |

## Implemented in part

- **SQLite files and volumes.** A `database` service of engine `sqlite` or `volume` is restored over its own files only, with the services that mount them stopped; a scheduled job that starts during the restore is not held back. Only SQLite files inside a volume are copied consistently ([Databases](./reference/databases.md#volumes)).
- **Cloning a database.** Same server and same engine only; roles and grants are not copied.
- **SMTP.** An `smtp` connection is a notification channel only with `to`. Mail is plain text, one refused recipient fails the whole delivery, and the only authentication is `PLAIN` or `LOGIN`.
- **Remote builds (`build.on`) have rules.** They apply to **commits** only: a tag, a digest, a version, a rollback or a promotion goes to the server that runs the service. The builder must hold the same project file as the server that runs the service, and its build variables (scope `build:project/service@env`) in its own secret store; the dashboard needs a deploy secret for both servers. A server that runs a service refuses to build its commits itself when `build.on` names another server, and so does an agent called directly (`409`): without the dashboard's handoff, nothing is built. Pull-request previews of such a service are not handed off and are refused for the same reason. A builder keeps the newest `platform.build_limits.keep_images` images it built, and a build that is cancelled in the dashboard is stopped on the builder, but an image already moved stays on the serving server until pruned. See [Building on another machine](./build-on.md).
- **Build ceilings are enforced on the builder only.** A build-only deployment (`build.on` naming this server) is checked against `platform.build_limits` before anything is downloaded and refused with the ceiling named. A build of a service that runs on the same server is not checked against them: its author owns the machine.
- **Replicas.** `replicas` runs several containers of a service on **one** server. There is no way to spread a service over several servers, nor to change the number by itself with the load.
- **Previews.** Every service of a pull request environment is deployed with the same version.

## What has been tested

The agent and its installer were run on Debian 12 and 13, and the connected install on arm64. The agent, the dashboard and the MCP server have automated tests, including tests against a real Docker engine.

Not tested on real servers:

- Other Linux distributions. SELinux-enforcing hosts, rootless Docker and podman are not supported.
- amd64 hosts. The agent and its real-engine tests run on amd64 machines in CI, but the binaries have not been run on a real amd64 server.
- SSH login with a password, and `sudo` that asks for a password.
- Uninstall on a host where ufw is active.
- A hardware passkey.
- Access through a private network or a Cloudflare Tunnel.
- A GitHub webhook delivery from a real pull request, end to end.

## Certificates and DNS

- A Let's Encrypt certificate was issued once, on one server (HTTP-01 behind Cloudflare). Renewal, including after a reboot, and the dashboard installer's own ACME setup have not been checked. Other runs used Caddy's internal CA.
- The certificate watch reads what the proxy serves on `127.0.0.1:443`. A name served elsewhere, a proxy on another port, or TLS terminated by a CDN in front is not watched; the agent has no view of the certificate a visitor is given.
- The agent renews its server certificate by itself and the dashboard's client certificate is replaced by rotating the server's credentials; the certificate authority (10 years) is never renewed. The renewal and the rotation have been run against a real agent process, not under systemd on a real server.
- Cloudflare behaviour (account-scoped tokens, rate limits, propagation, IPv6) comes from Cloudflare's documentation, not from tests.

## GitHub

- The dashboard talks to github.com only. GitHub Enterprise Server, SAML-protected organisations and fine-grained tokens limited to one repository have not been tried.
- A deployment asked while another of the same service runs waits, or replaces the one still waiting (`concurrency.cancel_pending`); there is no other queue.
- A dashboard restart during a build leaves the commit status at `pending`.
- A run that finishes after its pull request was closed is only skipped when a GitHub token is connected.
- Running more than a few previews at once has not been tested, and a preview gets no database of its own.

## Builds

- Only the engine's classic builder is used, so BuildKit features (`RUN --mount`, `# syntax=`) are not available. `platform` builds are the exception: they use `docker build --platform`, without memory or CPU limits.
- There are no build secrets, only plain build arguments.
- The build cache is pruned only when `platform.retention.build_cache` is set, and the limit covers BuildKit's cache: the layers of the engine's own builder are images. The pruning has been tested against a fake engine only.
- A build with `network: host` runs repository code in the host network namespace. Enable it only for repositories you trust.
- A large Next.js build can need several GiB. Set `build.memory` from a measurement, not from the default.
- Presets have no pre-build step, do not detect Nuxt, SvelteKit, Remix or Astro, and only read the root of a monorepo.

## Deployments

- A rollback restores the image, not the database schema. A migration that fails halfway is not undone, which is why the `backup` step before it exists.
- Metric gates (`run.analysis`) ask the instant query API of a Prometheus-compatible server, once per interval, with no credentials (put a local proxy in front for one that needs them). They judge numbers, not traffic, so the metric is only as good as your labels at telling the new container from the old one. The gate against a real Prometheus is tested; Mimir, VictoriaMetrics and Thanos are assumed to answer the same API and have not been tried.
- A canary (`run.canary`, see [Deployments](reference/deployments.md)) uses fixed steps: there is no way to pause, promote early or abort one, and no automatic choice of the percentage from a metric. The share is of visitors that accept cookies; a client without one is drawn at every request. A visitor is drawn again at each step, and a page loaded at the end of one step can ask for its assets at the next: as with any switch, a hashed asset of the previous version is not served by the new one.
- A stopped service (`enabled: false`) is not special to what calls it: its scheduled jobs that call it fail like any job whose target is down, and its domains answer `503`. There is no timed stop and no automatic start, and a stopped service is not counted in the availability record as an outage.
- Tabs that stay open across a switch do not get the previous version's static assets.
- Past logs are copied when the agent removes a container. The log of one removed by hand (`docker rm`), or that the engine had already rotated away (`run.log`), is not kept. A search stops after 20 seconds or 2000 lines and says so, and reads the last 200,000 lines of the current log. A level is found only when the line itself states it: the following lines of a stack trace have none.
- Automatic image updates have run from Docker Hub to the switch of traffic with a stand-in for the Docker engine, not on a real server yet. A promotion deploys by digest: a target service with `on.image_update` stops updating until a tag is deployed there.
- A deployment of an image without a `HEALTHCHECK` waits the `stable_after` delay (about 10 s) at the switch step.
- The agent's schema upgrade only goes forward. The database is copied first, and an older agent refuses a newer schema.

## Databases and backups

- PostgreSQL 16 is the version tested on real servers.
- S3 is tested against MinIO, not against AWS, R2, Scaleway or Backblaze. An upload above 5 GiB is refused (no multipart upload).
- Roles and their grants are not part of a dump. A restore over a live database drops table grants and holds locks while it runs.
- The restore test compares row counts, not content. A dump that needs roles or extensions the target does not have is not checked.
- The managed PostgreSQL runs one instance per server, has no automatic major upgrade, has a memory cap but no CPU cap, and a managed database writes backups to the same disk by default. Add an S3 destination.
- Removing a database service from its file does not drop its role and database from the managed instance.
- Backups cover an application volume only when a `database` service of engine `volume` names it. A server's own files and secrets are saved when [its backup is on](./reference/databases.md#the-server-itself), without the deployment history, the generated environments or what identifies the machine (its token and certificates). Nothing covers host-mounted data, the dashboard's data unless its [automatic copies](./hosting.md#what-to-back-up) are on or the agent's own database (beyond its daily copies).
- The [automatic copies of the dashboard](./hosting.md#what-to-back-up) hold 256 MiB compressed at most, and are restored by hand on the host. The master key is not in them: keep it apart.

## Alerts and monitoring

- An event raised while the agent is not running is never raised at all, and one still queued when the agent is killed is lost. What reached the history unsent (`failed`, `dropped`, `no_channel`) is sent again when channels come back, within 24 hours and three attempts. The agent cannot report its own death: use the heartbeat.
- `dashboard.unreachable` is raised by an agent that connects out and loses the link for three minutes. It says nothing about an agent on a listener, and an agent that is gone cannot raise anything: with two servers or more another one tells ([`server.unreachable`](./reference/notifications.md#a-server-that-is-gone)), as long as the dashboard runs; with one, the heartbeat or `up == 0` on a Prometheus scraping `/metrics` does.
- `proxy.drifted` says that the proxy no longer served what the agent had applied and was put right. It does not say what changed it, and a drift that lasts is reported once an hour.
- The Telegram and Slack APIs and SMTP relays have only been exercised against fakes. The secret half of a channel must be written on each agent before it can send.
- A [status page](./dashboard.md#status-pages) is as available as the dashboard that serves it, covers container services only, and says about an incident only what its one message says: there is no list of updates, and nobody can subscribe to it.
- An item of *Needs attention* is put aside for this dashboard only: it stops no notification, and the server's own pages still show it.
- Pending system updates are read from the package lists the machine already has: the agent refreshes nothing, and says *Cannot tell* when they are old. The checks for Fedora, RHEL, Arch and Alpine are tested on recorded output, not on real servers.
- Host and container statistics are kept for 24 hours by default (`platform.retention.stats`); longer history and trends are for a Prometheus scraping `/metrics` ([Metrics](reference/metrics.md)), which has CPU, memory, network and restarts per service, not per container.
- The delivery numbers (DORA) are computed from what the agent recorded: deployments it made and outages it watched, over 30 days at most. A deployment started outside Keelson is invisible, and the lead time only covers the deployments whose commit time the caller sent: the page says what share that is.
- The dashboard colours resource usage at fixed 85 and 95 percent. The agent alerts at the configured `disk_percent` and `memory_percent`.

## Security and API

- The audit trail is not shipped off the server.
- Rotating a server's credentials does not replace its certificate authority, the dashboard's master key or the secrets of connections, and CI jobs or a second dashboard need the new values by hand ([Suspected leak](./reference/security.md#suspected-leak) lists what is left to do).
- The [image scan](./reference/security.md#image-scanning) covers the packages of the distribution and those of most languages, not Java archives (`.jar`), and so does the [gate](./reference/security.md#refusing-vulnerable-images). The gate judges when a deployment is made: a vulnerability published later does not stop an image that serves. A finding is accepted per service in a project's file, so an image of a container that is no service cannot be acknowledged. Only a critical one that an update fixes is [notified](./reference/notifications.md#events): alert on `keelson_image_vulnerabilities` for the others.
- A route's [password protection](./reference/proxy.md#password-protection) is HTTP basic authentication: one shared list per route, no session, no logout, no second factor. It needs Caddy 2.8 or later.
- API tokens have three scopes: `read`, `deploy` and `config`. A token can be limited to projects, not to a service or an environment, and a `config` token can also edit configuration and write secrets.
- The [review of a project](./dashboard.md#the-review-of-a-project) reads its file, not the containers that run, and a finding cannot be put aside.
- A service on the host network may listen on all interfaces and bypass a CDN unless the firewall closes the ports.
- The disk forecast follows one disk, the one that holds the agent's data, over the last 7 days and in a straight line: a disk that starts to fill suddenly is told by `disk.high`, not by the forecast.
- A full disk makes signed requests fail with `507`.

## Interface

- Some settings exist only as YAML or an environment variable: `platform.proxy` and its certificates, the IP allowlist (`KEELSON_ALLOWED_IPS`, which also applies to agents that connect out), and the access log of Caddy.
- The phone layout (390 px) is checked on the main pages only. Some tables scroll sideways.
- Updating or uninstalling the agent of a connected server is a command you run on the server, not a button.
- The one-click dashboard update needs an install made by `install.sh` (a compose project in `DIR` with systemd on the host) and a pinned version (`KEELSON_VERSION=vX.Y.Z`, not `latest`); it does not update the agents of your servers, and it only goes forward. It has been run for real only on Docker Desktop (macOS) with the host script called by hand: the systemd units are checked by `systemd-analyze verify` and by tests, not yet by an update on a real server. A rolled-back update leaves the systemd unit marked failed on purpose.
- Configuration versions are mostly saved without a comment.
- The first load of a server's overview after the dashboard has been idle can take two or three seconds.
