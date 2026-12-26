# Documentation

Easier to read and search at **[0x2u.github.io/keelson](https://0x2u.github.io/keelson/)**.

New here? Start with [Getting started](./getting-started.md).

## Guides

| Page | For |
|---|---|
| [Getting started](./getting-started.md) | Install, add a server, put a first app online |
| [Everyday tasks](./everyday.md) | What to press when something is down, to deploy, to restore, to update |
| [Concepts](./concepts.md) | The words: project, service, environment, deployment |
| [The dashboard](./dashboard.md) | What each page is for |
| [Hosting the dashboard](./hosting.md) | Address, GitHub, backups, updates, lost password, security |
| [Accounts and single sign-on](./accounts.md) | Give access to other people |
| [Templates](./templates.md) | The ready-made apps |
| [Building on another server](./build-on.md) | Build on one machine, run on another |
| [GitHub Action](./github-action.md) | Deploy from your own CI |
| [MCP server](./mcp.md) | Let an AI assistant read and drive your servers |

## Reference

| Page | For |
|---|---|
| [Configuration](./reference/configuration.md) | Every key of the files |
| [Deployments](./reference/deployments.md) | Steps, health checks, rollback, canary, approvals, replicas |
| [Builds](./reference/builds.md) | Dockerfiles, presets, limits |
| [Previews](./reference/previews.md) | One copy of the project per pull request |
| [Variables and secrets](./reference/environment.md) | Where values come from and which one wins |
| [Connections](./reference/connections.md) | Bots, buckets, registries |
| [Reverse proxy](./reference/proxy.md) | Domains, certificates, passwords, static files |
| [Scheduled jobs](./reference/jobs.md) | Tasks on a schedule |
| [Databases and backups](./reference/databases.md) | PostgreSQL, MySQL, SQLite, volumes, restore |
| [Notifications](./reference/notifications.md) | Alerts: channels, events, thresholds |
| [Metrics](./reference/metrics.md) | Prometheus and Grafana |
| [Delivery performance](./reference/delivery.md) | How often and how safely you deploy |
| [Servers](./reference/servers.md) | Install, connect, update and remove an agent |
| [Agents that connect out](./reference/relay.md) | How an agent calls the dashboard |
| [The agent](./reference/agent.md) | Its commands and options |
| [Dashboard settings](./reference/dashboard.md) | Its variables, and what happens behind its buttons |
| [API](./reference/api.md) | Every route |
| [Schemas and examples](./reference/schemas.md) | For your editor |
| [Security model](./reference/security.md) | What protects your servers |

## Project

| Page | For |
|---|---|
| [Known limits](./limitations.md) | What it does not do, and what is not tested |
| [Versions and compatibility](./stability.md) | What an update never breaks |
| [Roadmap](./roadmap.md) | What comes next |
| [Architecture](./architecture.md) | How the parts fit together |
| [Development](./development.md) | Build and test Keelson |
| [UI guidelines](./design.md) | Rules for the screens of the dashboard |

## Examples

Complete files in [`examples/`](./examples), all checked by `keelson-agent config validate --strict`.

| File | Shows |
|---|---|
| [`server.yaml`](./examples/server.yaml) | A server: proxy, limits, connections, alerts |
| [`projects/shop.yaml`](./examples/projects/shop.yaml) | A Next.js shop with PostgreSQL, staging, previews and jobs |
| [`projects/web-image.yaml`](./examples/projects/web-image.yaml) | An image behind a domain, a worker, a redirect |
| [`projects/static-site.yaml`](./examples/projects/static-site.yaml) | A static site |
| [`projects/monorepo.yaml`](./examples/projects/monorepo.yaml) | An API, a site and an extension from one repository, built on another server |
| [`projects/web-extension.yaml`](./examples/projects/web-extension.yaml) | A signed browser extension |
| [`projects/api-only.yaml`](./examples/projects/api-only.yaml) | An API and a worker with Redis |
| [`projects/discord-bot.yaml`](./examples/projects/discord-bot.yaml) | Bots with no domain |
| [`projects/sqlite-app.yaml`](./examples/projects/sqlite-app.yaml) | An app with SQLite |
| [`projects/game-server.yaml`](./examples/projects/game-server.yaml) | A TCP service on its own port |
| [`projects/keelson-self.yaml`](./examples/projects/keelson-self.yaml) | The dashboard managing itself |
| [`reserved/`](./examples/reserved) | Files refused because they use planned features |
| [`prometheus/`](./examples/prometheus) | Prometheus settings and alert rules |
| [`fail2ban-caddy/`](./examples/fail2ban-caddy) | fail2ban filters for Caddy |
