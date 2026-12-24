# Roadmap

Direction, not a promise: nothing here has a date. The goal is a tool a DevOps team can run in production for its whole infrastructure: see everything that happens (logs, metrics), be told what is unsafe (security audits), and keep servers and applications current (updates) without losing the ability to say no. [Known limits](./limitations.md) lists what is true today; this page lists where it should go.

Rules for every item:

- It reuses what exists (the agent, `/v2/metrics`, the audit trail, metric gates, notifications) before adding a component.
- It is off by default when it acts on its own, and every automatic action leaves an audit entry and can be gated, windowed and rolled back.
- It works on one server with no extra service, and scales to many through the dashboard.

## Where this is going

The aim is to run a whole infrastructure from Keelson: no need to connect to a server to check it, update it or change its configuration. That is wider than deploying, and it comes in three layers, each one built on the one before:

| Layer | What it covers | State |
|---|---|---|
| **Run** | Deploy, roll back, routes and certificates, secrets, jobs, backups | Exists. This is what is verified today |
| **Operate** | See (logs, metrics, alerts), secure (scan images, audit the host), update (images, agents, the operating system), change the configuration of a host from the dashboard | Sections 1 to 3 below, in the order at the end |
| **Provision** | Create and describe the machines themselves: servers at a cloud provider, DNS, firewall, networks, as files in the same format as a project, planned before applied, with the same audit | Later. Not started, no design yet: it comes after Operate, and it does not need to copy Terraform to be useful |

How the Operate layer acts on a machine, so that no layer needs a shell:

- **A closed list of host actions, never a command line.** Each action (update the packages, restart a service, change a firewall rule, reboot) is named, takes typed arguments and checks them. The agent runs as an unprivileged user, so what needs root goes through a small root helper started by a request file, the way the dashboard's updater, *Use this machine* and *Settings, Address* already work.
- **Read first.** A host check only reports. Every action that changes a host is off until it is turned on for that server, can be gated and windowed, writes an audit entry, and says how it is undone.
- **No remote terminal.** If a task still needs one, that is a gap to fill with an action, not a feature to add.

## Simple first, detailed on request

Every setup has two doors. The first door is one click or one command: Keelson talks to the provider's API, asks for the one approval it needs and fills the fields itself. The second door, folded under *Advanced*, is the manual form for whoever wants to control each field. No flow starts with a form of credentials.

| Setup | Simple door | Status |
|---|---|---|
| GitHub | *Connect GitHub*: Keelson creates the App through GitHub's manifest flow; name and owner are options, not questions. The same button replaces the manual fields in *Add a connection* | done |
| GitHub, no public https address | Device-flow sign-in with a one-time code, so a dashboard on a laptop or behind a VPN can read repositories | planned |
| Cloudflare | A link to Cloudflare's token page with the permissions already ticked, then paste one token; zones are read from it | planned |
| Public name of the dashboard | Type a domain: Keelson creates the DNS record (through the Cloudflare connection), adds the route, sets `KEELSON_PUBLIC_URL` and checks the certificate | planned |
| AI assistant (MCP) and API tokens | *Connect an assistant*: pick the tool, get a scoped token and the ready-to-paste configuration, with a copy button | planned |
| Two-factor and passkeys | One guided screen: scan the code or tap the key, save the recovery codes, done | planned |
| Telegram | Paste the bot token, press *Start* on the bot in Telegram: the chat id is read from the first message | planned |
| Slack and other channels | An incoming-webhook link with a test message; no field except the URL | planned |
| S3 backups | Presets for AWS, Cloudflare R2, Backblaze and Scaleway with the endpoint filled in, and a *Test and create the bucket* button | planned |
| Servers | One command or an SSH wizard (done); *Import* from a previous Keelson | done in part |

## First run: what an audit of a clean install found

Done: the setup link carries the token (nothing to copy from a log); Home shows a *Get started* list worked out from what exists; *Add a connection* connects GitHub in one click.

Still to do, in order of weight:

1. **The https wall.** Without a public https address (`KEELSON_PUBLIC_URL`), three first-day things stop: connecting GitHub, passkeys, and adding a server by the one command. The shared step now takes the domain and gives the install command with it filled in (done). Still to do: apply the address from the dashboard, by the installer's host helper (the one that does one-click updates): it must test https after the change and put the loopback setup back when the test fails, because a wrong domain would otherwise leave the dashboard unreachable.
2. **The second-factor step of setup** opens the full Settings page inside the app shell. It should be a focused step of the setup, with the QR code, the confirmation code and the recovery codes on one screen.
3. **Cloudflare** asks for four steps of copy and paste and the password. Open Cloudflare's token page with the permissions already chosen, then paste one token.
4. **New project** offers three doors with paragraphs. Use a visual choice (repository, image, file) with the most likely one pre-selected from what exists (GitHub connected: repositories first).
5. **Project and server configuration** are YAML in an editor with a side panel. Add a form view of the common keys (port, domain, health check, environment variables) with the YAML one click away, and keep the file as the source of truth.
6. **Text density.** Help texts are long and the commands inside them are not copy-friendly. One sentence per field, the detail in a *Learn more* popover.
7. **A GitHub App whose webhook address went stale.** When the dashboard's public address changes, GitHub keeps calling the old one and push-to-deploy stops. *Settings, Integrations* now compares the two, warns and repairs it in one click (done). Still to do: say it in *Needs attention* too.

## Interface redesign

The current screens work but are not good enough for a product used daily. A redesign, done once the flows above exist, covers: a calmer information hierarchy (what needs attention first, the rest one click away), consistent states (empty, loading, error, stale) on every page, a command palette and keyboard navigation, a phone layout for every page, light and dark themes checked for contrast, and a first-run path that gets from install to a first deployment without leaving the dashboard. [UI guidelines](./design.md) keeps the rules until then.

## What exists as a base

| Area | Today |
|---|---|
| Metrics | `GET /v2/metrics` (Prometheus text), requests, errors and latency per host, CPU and memory per service, tested alert rules, DORA numbers |
| Gates | `run.analysis` against a Prometheus-compatible API, canary, soak, rollback |
| Audit | Local audit trail of the dashboard and of each server |
| Alerts | Events, Telegram and Slack channels, thresholds, heartbeat |
| Backups | Encrypted PostgreSQL backups, S3, restore tests |
| Updates | One-click dashboard update (pinned version), agent update by command |

## 1. Logs and observability

Gaps today: no search across the logs of a service, nor by level; no network and restart metrics per container, no histograms of the agent's own work; no disk trend.

| Item | Detail |
|---|---|
| Persistent logs | *Shipped*: the log of every container a deployment replaces is kept, with size and age retention, and searched from the *Past logs* tab. Still to do: search across the logs of a service and filter by level |
| Log shipping | Forward to Loki, OTLP, syslog or a file, per service or per server, with labels `project`, `environment`, `service`, `server`, `version` |
| Structured fields | Parse JSON lines, show fields, link a line to the deployment that was serving |
| Proxy metrics | *Shipped*: `keelson_http_*` in `/v2/metrics`, requests, errors and latency histograms per host, from Caddy's access log (which Caddy rotates), with alert rules |
| Container metrics | *Shipped*: CPU and memory per service. Still to do: network and restarts; latency histograms for the agent's own work (deployments, builds, backups) |
| Grafana | Ready dashboards (JSON, provisioned) for a server, a project and delivery; a documented Alertmanager setup beside the existing rules |
| OpenTelemetry | Metrics and traces export of the agent, deployment steps as spans |
| Trends | Disk time-to-full, memory and CPU trends in the dashboard; SLOs per service (availability and latency objective, error budget, burn-rate alerts) |
| Status | A read-only status page per project |

## 2. Security audits

Gaps today: the audit trail stays on the server; images are scanned only once they run; no scanning of certificates; no revoke-all or credential rotation.

| Item | Detail |
|---|---|
| Image scanning | *Shipped*: the images that run are scanned for known vulnerabilities when first seen and on a schedule, on the server's *Images* tab. Still to do: scan before the switch, an SBOM, Java archives, and a policy such as "block a deployment with a critical fixable CVE" as a gate |
| Secrets scan | Look for secrets in the repository checkout, build arguments and image layers |
| Host audit | Docker daemon and host checks in the spirit of CIS Docker Benchmark: exposed ports, host-network services, docker socket mounts, privileged containers, SSH and firewall settings, rootless gaps |
| Config audit | Services running as root, no healthcheck, no resource limits, no backup on a database, backups only on the same disk, secrets stale for long |
| TLS and exposure | Certificate expiry and chain as a visitor sees it, security headers per route, open ports compared to what the file declares |
| Findings | One page of findings with severity, first seen, owner, acknowledge with a reason and an expiry, mute; new findings raise a notification; export as JSON and SARIF |
| Supply chain | Verify image signatures (cosign) and digests; pin by digest |
| Audit trail | Ship it (syslog, S3, webhook), hash-chain it so a gap is detectable; a command to revoke all tokens and sessions and rotate agent credentials, and renewal of the agent's CA and client certificates |

## 3. Updates

Gaps today: updates of images are told, not taken; no watching of the base images of a build; updating an agent is a command; no maintenance windows (`window` is reserved); no report on the host's operating system.

| Item | Detail |
|---|---|
| Image update watch | *Shipped*: a new digest for a tag and a later tag of the same form, on the server's *Images* tab, with a notification. Still to do: a policy per service (`patch`, `minor`, `digest`), and show what changed |
| Automatic updates | Per service policy: notify only, deploy to staging, or deploy to production through the existing canary, metric gate and automatic rollback, inside a maintenance window |
| Security-driven updates | When a scan finds a fixable CVE and a patched image exists, propose or run the update |
| Source updates | Pull requests that bump the base image or the preset's runtime in a repository |
| Agent fleet | Update the agents of all servers from the dashboard, one at a time, with a health check and rollback; version skew shown |
| Host updates | Report pending operating system updates and reboot-required; optional unattended security updates with a window; never reboots without a rule |
| Managed databases | Minor upgrades with a backup and a restore test first; assisted major upgrades |

## 4. Teams and operations

| Item | Detail |
|---|---|
| Access | Accounts, roles, per-service and per-environment token scopes, single sign-on (OIDC), enforced two-factor |
| Approvals | Gates that ask for N approvers, with notification and expiry |
| Change history | Who changed what in the files, with diff and a required comment; configuration as code from a Git repository |
| On-call | Notification routing by severity and schedule, PagerDuty, Opsgenie, email through SMTP as a channel, acknowledge and mute for "Needs attention" |
| Incidents | A timeline of one incident across deployments, alerts and log lines |
| API | A stable, versioned API and Terraform provider |

## 5. Data and platform reach

| Item | Detail |
|---|---|
| Databases | MySQL, MariaDB, Redis, MongoDB; multipart S3 upload; backups of volumes and of `/etc/keelson`; database per preview; clone |
| Replicas and balancing | `replicas`, health-based balancing, zero-downtime on more than one container |
| Sources | GitLab, Gitea, Forgejo, polled Git |
| Runtimes | Kubernetes and Nomad drivers; Docker Compose import |
| Builds | **Build on another machine (`build.on`), end to end: the dashboard asks the builder to build, the image moves to the serving server, the build runs where its database tunnel and secrets are (first, it blocks migrating projects that build against a database)**; BuildKit, build secrets, cache pruning, enforced build limits |
| Proxy | Other drivers, TCP routes, OIDC and basic auth in front of a route |

## Suggested order

0. A read-only health page per server: disk, pending operating system updates and reboot-required, SSH and firewall settings, unused images, certificates. It is the Host audit and Host updates reports below, and it comes with the image findings of the next step, because both answer the same question: what needs attention on this machine.
1. *Shipped*: persistent logs and the proxy RED metrics, because every later feature (SLOs, canary decisions, incident timelines) reads them.
2. Image scanning (*shipped*), then a findings page with acknowledge and mute, then the deployment policy gate.
3. Image update watch with notify-only (*shipped*), then automatic updates inside a window using the existing canary and rollback.
4. Audit trail shipping, roles and single sign-on.
5. Everything in section 5, driven by demand.
