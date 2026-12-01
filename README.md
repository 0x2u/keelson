<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/keelson-logo-dark.svg">
    <img src="docs/brand/keelson-logo-light.svg" alt="Keelson" width="300">
  </picture>
</h1>

[![CI](https://github.com/0x2u/keelson/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/0x2u/keelson/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/0x2u/keelson)](https://github.com/0x2u/keelson/releases)

Keelson runs *projects* of *services* on your own Docker servers. A small agent on each server deploys by push or by hand, health-checks, rolls back, runs jobs and backs up databases, and proves the backups can be restored. A web dashboard edits the agents' files and shows what they report. Lose the dashboard and your sites keep running.

> **Status: pre-1.0, one maintainer.** The core works and is tested. What has and has not been verified on real servers is under [Status](#status).

## Concepts

| Term | Meaning |
|---|---|
| **Server** | A machine with Docker and a Keelson agent. A laptop can connect as a server that only builds. |
| **Project** | What you own: its services, routes, secrets and environments, in one YAML file. |
| **Service** | One thing of a project, of a kind: `container`, `static` (files served by the proxy), `files` (versioned files, such as an extension), `job` or `database`. |
| **Environment** | A copy of the project: `production`, `staging`, one preview per pull request. It may live on another server. |
| **Deployment** | One attempt to put a version of a service into service: steps, a health gate, a log, a way back. |
| **Connection** | A named link to something outside, such as `telegram/ops` or `s3/backups`. The secret half is write-only. |

More in [Concepts](docs/concepts.md).

## Quick start

A step-by-step version, with what to expect at each step, is in [Getting started](docs/getting-started.md).

You need a Linux server for the dashboard (Docker with the compose plugin 2.24 or newer) and a Linux server for your services (systemd, amd64 or arm64, [Docker installed](https://docs.docker.com/engine/install/), outbound HTTPS to the dashboard). They can be the same machine to try it out. For real use, give the dashboard its own server, since it holds the credentials of every agent.

Debian 12 and 13 are tested; other distributions are not verified, and SELinux-enforcing hosts, rootless Docker and podman are not supported.

**1. Install the dashboard.**

```bash
curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh -s -- --domain keelson.example.com
```

With `--domain` (its DNS record must already point at the server), a Caddy in front gets the certificate. Without it the dashboard listens on `127.0.0.1:3000` only. The script prints the address and a one-time **setup token**. Open the address, enter the token, choose the admin password and **download the recovery file**. Options are in [Hosting](docs/hosting.md).

**2. Connect a server.** *Servers, Add server, Connect with one command* shows a command to run on the server:

```bash
curl -fsSL https://keelson.example.com/install | sudo sh -s -- --code <one-time code> --name vps-1
```

The agent installs itself and opens one outbound HTTPS connection to the dashboard. It needs no inbound port, certificate or firewall rule. To serve a service on a public domain, the server also needs a Caddy dedicated to Keelson ([Reverse proxy](docs/reference/proxy.md)).

**3. Create a project.** *Projects, New project* offers three doors:

- **From an image** (no GitHub): type an image with its tag (`traefik/whoami:v1.10.3`), choose the server and the port, optionally a domain, review the file and create the project. It deploys at once.
- **From a repository**: under *Settings, Integrations* press *Connect GitHub*; the dashboard creates a private GitHub App, you approve it once. Then pick a repository and a server; the dashboard proposes the services it finds and builds on the server. From then on each push deploys, and pull requests can get previews.
- **Import a project file**: paste a project file you wrote.

**4. Deploy and roll back.** Push to the linked branch, or press *Deploy* on the service and choose a version. The deployment page shows its steps as they run, and what still serves if something fails. *Roll back* redeploys what served before; *Promote* deploys to another environment exactly what serves here, with no rebuild.

## What a project looks like

A project is one file, `projects.d/shop.yaml` on the server. The dashboard writes it, and you can edit it by hand: unknown keys and other problems are reported with their line. This example is complete and valid: a web service behind Caddy with a health gate, a soak and a canary, a database with a nightly backup taken and verified before each migration, a nightly job, and a preview per pull request.

```yaml
schema: 2
project: shop
source: {repo: example/shop, branch: main}

environments:
  production: {}
  previews:
    from: production
    per: pull_request                  # one environment per pull request, removed when it closes
    ttl: 72h
    routes: [{host: "pr-{pr}.shop.example.com", to: web}]

services:
  web:
    kind: container
    build: {preset: nextjs}            # or a Dockerfile; built on the server
    run:
      port: 3000
      health: {path: /api/health}      # must answer before the traffic switches
      soak: 60s                        # watched this long after the switch; back to the old version if it fails
      canary: {steps: [10, 50], hold: 1m}   # 10% of the visitors, then 50%, each step watched
    on: {push: {branches: [main]}, pull_request: true}
    uses: [{database: db, env: DATABASE_URL}]
    secrets: [SESSION_SECRET, CRON_SECRET]
    before_activate:
      - {name: backup, backup: db}     # a failed backup stops the deployment
      - name: migrate
        run: {command: [node, migrate.js]}
  db:
    kind: database
    engine: postgres
    managed: true
    backups:
      schedule: "0 3 * * *"
      keep: 30
      destinations: [{local: /var/backups/shop}]
  daily-report:
    kind: job
    schedule: "0 7 * * *"
    http: {url: "https://shop.example.com/api/cron/daily-report", bearer: {secret: CRON_SECRET}}

secrets: [SESSION_SECRET, CRON_SECRET]
routes:
  - {host: shop.example.com, to: web}
  - {host: www.shop.example.com, redirect: {to: "https://shop.example.com{uri}", code: 308}}
```

The server has its own file, `server.yaml`, for what belongs to the machine: the proxy, build limits, notification channels and the non-secret half of its connections. The full reference is [Configuration](docs/reference/configuration.md) and the pages it links to. Complete files to adapt are in [`docs/examples`](docs/examples).

## Features

**Deployments**
- Health-gated deployments with automatic rollback, in place or blue/green behind Caddy. After the switch a *soak* watches the new version and puts the old one back if it turns bad.
- **Metric gates**: during the soak the agent asks your Prometheus (or Mimir, VictoriaMetrics, Thanos) the queries you chose, an error rate or a latency, and sends traffic back when one stays out of bounds.
- **Canary rollouts**: `canary: {steps: [10, 50]}` gives the new version 10% of the visitors, then 50%, then everyone, each step watched by the same checks. A browser stays on the version it was given. Caddy only.
- Steps around a deployment: tests before the build, a migration or a verified backup before the switch, an HTTP call after it. A manual gate makes a deployment wait for an approval.
- Services of other kinds: static sites and versioned files served by the proxy, scheduled jobs, databases. Rollback is the same everywhere: the previous image, the previous link, the previous set.
- Environments in one file: staging on another server, a preview per pull request with its own domain, removed when the pull request closes, at its TTL or at the cap.
- Builds on the server that runs the service, or on another server or a connected laptop, within memory and CPU limits. Nothing is pushed to a registry. Presets for Next.js, Node.js, Vite and static sites cover repositories without a Dockerfile.

**Data**
- PostgreSQL: declare an existing server, or have the agent run one PostgreSQL per server with a database and a role per service. SQLite files on a volume are backed up consistently. Scheduled backups are read back and verified, encrypted with [age](https://age-encryption.org) to keys the agent never holds, and stored locally or in S3-compatible storage with retention.
- Guided restore into a new database, a restore test that compares row counts, and a key check. The proofs are recorded, so you know which backups you have actually restored.

**Operations**
- Configuration from forms or a YAML editor, with validation, diff and versions. The agent applies it without a restart and refuses a change that would orphan a running service unless you confirm.
- Notifications to Telegram, Slack, a webhook, e-mail or a heartbeat URL for failed or rolled-back deployments, services down, failed jobs, certificates and disk, sent by the agent itself so they still work when the dashboard is down.
- Caddy with automatic TLS for services, static sites, redirects and your own certificates.
- Secrets and connections are write-only; a service that needs a redeployment after one changed is shown as stale.
- Live logs, container statistics and an activity feed across servers.
- A Prometheus `/metrics` endpoint on every agent with tested example alert rules ([Metrics](docs/reference/metrics.md)).
- **Delivery performance**: the four [DORA](https://dora.dev/) numbers for the whole fleet, computed from the deployments and outages the agents already record ([Delivery performance](docs/reference/delivery.md)).

**Access**
- Two-factor sign-in (TOTP, recovery codes, passkeys), revocable sessions, an audit log, an optional IP allowlist, secrets encrypted at rest.
- Scoped, expiring API tokens (`read`, `deploy`, `config`), an operator API and an [MCP server](docs/mcp.md) so an AI assistant can read your servers and, if you allow it, deploy and roll back.

Not every feature has been verified on a real server. See [Status](#status) and [Known limits](docs/limitations.md).

## How it works

```mermaid
flowchart LR
  B[Browser] --> D[Dashboard]
  GH[GitHub webhooks] --> D
  CI[CI with the GitHub Action] -- "signed deploy request" --> A1
  subgraph S1["Server: vps-1"]
    A1[Agent] --> K1[Docker]
    A1 --> P1[Caddy]
  end
  subgraph S2["Server: vps-2 (outbound only)"]
    A2[Agent] --> K2[Docker]
    A2 --> P2[Caddy]
  end
  D -- "mutual TLS" --> A1
  A2 -- "one outbound HTTPS connection" --> D
  A1 -- alerts --> N[Telegram, webhook, heartbeat]
  A2 -- alerts --> N
```

The agent is one static Go binary per server. It talks to the local Docker engine, drives Caddy, and keeps its configuration (YAML files), history and statistics on the server. Health checks, rollbacks, backups and alerts all run in the agent, so the dashboard can be switched off without stopping your sites. The dashboard reaches an agent in one of two ways: the agent dials out to the dashboard (the default, so nothing listens on the server), or the dashboard connects to the agent over mutual TLS. Both carry the same `/v2` API.

CI can call a directly reachable agent with the [GitHub Action](docs/github-action.md), without going through the dashboard. Alternatively the dashboard's GitHub App builds and deploys each push without a CI workflow. Builds run on a server's own Docker engine.

Secrets are write-only: once saved, a value is never shown again, logged or returned by the API. More in [Architecture](docs/architecture.md).

## When to pick something else

- Coolify, Dokploy, CapRover and Dokku are broader. They offer catalogues of one-click apps and databases, and several support Docker Compose or several users. Keelson has none of that.
- Dokku and CapRover fit best if you want a Heroku-style `git push` workflow.
- Kamal deploys over SSH from your machine or CI, with no dashboard and no agent left on the server. If that is enough for you, it has less to run than Keelson.
- Keelson assumes one operator, manages Docker hosts only (no Kubernetes or Swarm), has PostgreSQL and SQLite as its only database engines, and has build presets only for Node.js and static sites. Any other stack needs a Dockerfile.
- Keelson fits if you want each server's agent to own deploys, rollbacks and backups, with a dashboard on top that you can lose without losing the sites.

## Status

Keelson is pre-1.0, developed by one maintainer and used on its author's own servers. Expect rough edges and breaking changes until 1.0.

- The agent, the dashboard and the MCP server have automated test suites, including tests against a real Docker engine.
- Not yet verified on a real server: Linux distributions other than Debian, certificate renewal by ACME, GitHub Enterprise Server, and the S3 destination against providers other than MinIO. Previews have not been run from a real GitHub pull request.
- The schema reserves more than the agent runs; `keelson-agent capabilities` lists both, and [Known limits](docs/limitations.md) lists what is planned and what is not verified.

## Documentation

The [documentation index](docs/README.md) lists every page. Good starting points:

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Install, connect a server, deploy a first project |
| [Concepts](docs/concepts.md) | Project, service, environment, deployment, connection, route, secret, server |
| [Hosting the dashboard](docs/hosting.md) | Install, environment variables, backup, reverse proxy, GitHub integration, hardening |
| [Architecture](docs/architecture.md) | Components, state, how servers are reached |
| [Reference](docs/README.md#reference) | Configuration, deployments, builds, previews, proxy, jobs, databases, notifications, API, security |
| [Examples](docs/examples) | Project files to adapt: a Next.js site with PostgreSQL, a static site, a Discord bot, a monorepo, an extension |
| [Known limits](docs/limitations.md) | What is not supported or not verified |
| [Development](docs/development.md) | Building and testing each component |
| [Contributing](CONTRIBUTING.md) | How to propose and submit a change |
| [Security](SECURITY.md) | Supported versions and how to report a vulnerability |
| [Changelog](CHANGELOG.md) | What changed in each version |

## License

[MIT](LICENSE)
