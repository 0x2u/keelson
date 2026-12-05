<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/keelson-logo-dark.svg">
    <img src="docs/brand/keelson-logo-light.svg" alt="Keelson" width="300">
  </picture>
</h1>

<p align="center"><b>Deploy apps to your own servers, with the safety nets of a platform.</b></p>

<p align="center">
  <a href="https://github.com/0x2u/keelson/actions/workflows/ci.yml"><img src="https://github.com/0x2u/keelson/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://github.com/0x2u/keelson/releases"><img src="https://img.shields.io/github/v/release/0x2u/keelson" alt="Latest release"></a>
  <a href="https://0x2u.github.io/keelson/"><img src="https://img.shields.io/badge/docs-0x2u.github.io%2Fkeelson-informational" alt="Documentation"></a>
</p>

Keelson puts your apps on your own Linux servers and keeps them healthy. You press **Deploy** (or push to GitHub): the new version starts beside the old one, takes traffic only once it answers its health check, and **rolls back by itself** if it goes bad. Databases are backed up, and the backups are read back to prove they work.

A small agent on each server does the work, so your sites keep running even if the dashboard is down. The dashboard is where you set things up and watch them.

<p align="center"><img src="docs/images/deployment-rolled-back.webp" alt="A deployment that failed its health check: the pipeline shows where it stopped and the previous version keeps serving, with Deploy and Roll back buttons." width="860"></p>

> **Status: pre-1.0, one maintainer.** The core works and is tested; [Status](#status) says what has and has not been verified on real servers.

## Quick start

You need one Linux machine with **Docker** (compose plugin 2.24 or newer) and **systemd**, and root access. Debian 12 and 13 are the tested systems. Any small VPS will do.

**1. Install the dashboard.** One command, as root:

```bash
curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh
```

It starts the dashboard and prints a link. The dashboard listens on the machine only (`127.0.0.1:3000`), so on a remote server open it through an SSH tunnel, `ssh -L 3000:127.0.0.1:3000 you@server`, or add `--domain keelson.example.com` (a DNS record that already points at the machine) to get HTTPS on your own domain.

**2. Open the link and set a password.** Choose a password and download the recovery file. Keep that file somewhere safe: it holds the key that encrypts what the dashboard stores.

**3. Press *Use this machine*.** The machine that runs the dashboard becomes your first server: Keelson installs its agent, one click, nothing to type. To use another machine instead, or as well, *Servers, Add server* shows one command to run on it. The agent opens a single outbound connection, so no port has to be open there.

**4. Deploy something.** *Projects, New project, From an image*: type `traefik/whoami:v1.10.3`, port `80`, pick the server, and create. It deploys at once, and the page shows each step. To use a repository instead, connect GitHub in *Settings, Integrations*: pick the repository and every push deploys.

**5. Put it on a domain.** On the server's *Proxy* tab press **Enable the proxy**: Keelson starts a Caddy that gets certificates by itself. Give the service a domain, point its DNS record at the server, and it is live on HTTPS.

Updates later are one click too: *Settings, About* updates the dashboard, and *Servers, Update N servers* updates every agent. Nothing to type, and a failed update goes back by itself.

The same steps with what to expect at each one are in [Getting started](docs/getting-started.md).

## What you get

| | |
|---|---|
| **Safe deployments** | Health gate before the traffic switches, a watch period after it, automatic rollback, canary steps (10%, then 50%), steps before or after (tests, migrations, a verified backup). |
| **Push to deploy** | A GitHub App builds each push on your server. Pull requests get a preview on their own domain. No registry needed. |
| **Backups you can trust** | PostgreSQL and SQLite, scheduled, encrypted to a key the server never holds, read back after writing, with restore tests. |
| **Everything from the dashboard** | Servers, projects, routes, jobs, secrets, logs and updates, from forms or a YAML editor with diff and history. |
| **Alerts that survive an outage** | Telegram, Slack, e-mail or a webhook, sent by the agent itself. |
| **Plain files, no lock-in** | A project is one YAML file on the server. Edit it by hand if you like. |
| **Safe by default** | Two-factor sign-in, write-only secrets, an audit log, scoped API tokens, an [MCP server](docs/mcp.md) for AI assistants. |

<p align="center"><img src="docs/images/first-run.webp" alt="The first screen after setup: Use this machine as a server, then the Get started checklist." width="860"></p>

## What a project looks like

A project is one file on the server. The dashboard writes it, and you can edit it by hand:

```yaml
schema: 2
project: shop
source: {repo: example/shop, branch: main}

services:
  web:
    kind: container
    build: {preset: nextjs}            # or a Dockerfile, built on your server
    run:
      port: 3000
      health: {path: /api/health}      # must answer before the traffic switches
      soak: 60s                        # watched after the switch; back to the old version if it fails
    on: {push: {branches: [main]}}     # push to deploy
    uses: [{database: db, env: DATABASE_URL}]
  db:
    kind: database
    engine: postgres
    managed: true
    backups: {schedule: "0 3 * * *", keep: 30, destinations: [{local: /var/backups/shop}]}

routes:
  - {host: shop.example.com, to: web}
```

Services can also be static sites, versioned files, scheduled jobs and databases. [Configuration](docs/reference/configuration.md) is the full reference, and [Examples](docs/examples) has files to adapt: a Next.js site with PostgreSQL, a static site, a Discord bot, a monorepo.

## How it works

```mermaid
flowchart LR
  B[Browser] --> D[Dashboard]
  GH[GitHub] -- "push" --> D
  subgraph S1["Server A"]
    A1[Agent] --> K1[Docker]
    A1 --> P1[Caddy]
  end
  subgraph S2["Server B (outbound only)"]
    A2[Agent] --> K2[Docker]
    A2 --> P2[Caddy]
  end
  D -- "mutual TLS" --> A1
  A2 -- "one outbound HTTPS connection" --> D
  A1 -- alerts --> N[Telegram, webhook, e-mail]
  A2 -- alerts --> N
```

The agent is one static Go binary. It talks to the local Docker engine, drives Caddy, and keeps its configuration, history and statistics on the server. Health checks, rollbacks, backups and alerts all run there. The dashboard configures and shows, so you can lose it without losing your sites. Secrets are write-only: once saved, a value is never shown, logged or returned by the API. More in [Architecture](docs/architecture.md).

## When to pick something else

- Coolify, Dokploy, CapRover and Dokku are broader: catalogues of one-click apps, Docker Compose, several users. Keelson has none of that.
- Dokku and CapRover fit best for a Heroku-style `git push` workflow.
- Kamal deploys over SSH from your machine or CI, with no dashboard and no agent left on the server. If that is enough for you, it has less to run.
- Keelson assumes one operator, manages Docker hosts only (no Kubernetes or Swarm), supports PostgreSQL and SQLite only, and has build presets only for Node.js and static sites. Any other stack needs a Dockerfile.
- Keelson fits if you want each server's agent to own deploys, rollbacks and backups, with a dashboard on top that you can lose without losing the sites.

## Status

Keelson is pre-1.0, developed by one maintainer and used on its author's own servers. Expect rough edges and breaking changes until 1.0.

- The agent, the dashboard and the MCP server have automated test suites, including tests against a real Docker engine, and the install and update paths are exercised on real systemd.
- Not yet verified on a real server: Linux distributions other than Debian, certificate renewal by ACME, GitHub Enterprise Server, and the S3 destination against providers other than MinIO. Previews have not been run from a real GitHub pull request yet.
- The schema reserves more than the agent runs; `keelson-agent capabilities` lists both, and [Known limits](docs/limitations.md) says what is planned and what is not verified.

## Documentation

The documentation site is at **[0x2u.github.io/keelson](https://0x2u.github.io/keelson/)**, and the same pages are in [`docs/`](docs/README.md). Good starting points:

| | |
|---|---|
| [Getting started](docs/getting-started.md) | From nothing to a running service, with what to expect at each step |
| [Concepts](docs/concepts.md) | Project, service, environment, deployment, connection, route, secret, server |
| [Hosting the dashboard](docs/hosting.md) | Install options, environment variables, backup, updates, HTTPS, hardening |
| [Reference](docs/README.md#reference) | Configuration, deployments, builds, previews, proxy, jobs, databases, notifications, API, security |
| [Known limits](docs/limitations.md) | What is not supported or not verified |
| [Development](docs/development.md) | Building and testing each component |
| [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) | |

## License

[MIT](LICENSE)
