# Documentation

New here? Read the [project README](../README.md), then follow [Getting started](./getting-started.md): it installs the dashboard, connects a server and deploys a first project. [Concepts](./concepts.md) explains the vocabulary in one page.

## Guides

| Page | What it covers |
|---|---|
| [Getting started](./getting-started.md) | Install the dashboard, connect a server, deploy a project from an image and from a repository, roll back |
| [Concepts](./concepts.md) | Project, service and its kinds, environment, deployment, route, connection, secret, server, the capability registry |
| [Hosting the dashboard](./hosting.md) | Install, environment variables, lost password, what to back up, reaching agents, the GitHub App, API tokens, a hardening checklist |
| [The dashboard](./dashboard.md) | What each screen shows and does |
| [Accounts and single sign-on](./accounts.md) | Roles, projects, sign-in with an identity provider, approvals by several people |
| [Templates](./templates.md) | The apps *New project* starts from, and how to add one |
| [GitHub Action](./github-action.md) | Deploy from CI with a signed request |
| [MCP server](./mcp.md) | Let an AI assistant read your servers and, with a `deploy` token, deploy and roll back |

## Reference

The agent, one page per area. Each page has the YAML keys, the behaviour and the API routes of its area; [API](./reference/api.md) lists all routes.

| Page | What it covers |
|---|---|
| [Configuration](./reference/configuration.md) | The server file and the project file: every key with its default, editing while the agent runs |
| [Deployments](./reference/deployments.md) | Steps, statuses, switch and replace, health, soak, metric gates, canary, gates, rollback and promote |
| [Environment variables and secrets](./reference/environment.md) | The write-only store, its scopes, stale services |
| [Connections](./reference/connections.md) | The types, the secret half, using one in a service |
| [Builds](./reference/builds.md) | Building on the server or on another machine, presets, build limits |
| [Previews](./reference/previews.md) | One environment per pull request |
| [Reverse proxy](./reference/proxy.md) | Serving services on a domain: routes, Caddy, certificates, the access log |
| [Scheduled jobs](./reference/jobs.md) | HTTP, host and container jobs |
| [Databases and backups](./reference/databases.md) | PostgreSQL and SQLite, encrypted backups, restore, restore tests |
| [Notifications](./reference/notifications.md) | Events, channels, thresholds |
| [Delivery performance](./reference/delivery.md) | The four DORA numbers |
| [Metrics](./reference/metrics.md) | `GET /v2/metrics` for Prometheus, alert rules |
| [The agent](./reference/agent.md) | Commands, flags, environment variables |
| [Agents that connect out](./reference/relay.md) | One command, one outbound connection, build machines |
| [Installing and connecting servers](./reference/servers.md) | Direct connection over mutual TLS, enrolment codes, removing the agent |
| [API](./reference/api.md) | Authentication, signing, pagination, every `/v2` route, the operator API |
| [Security model](./reference/security.md) | What protects the agent and the dashboard |

## Project

| Page | What it covers |
|---|---|
| [Architecture](./architecture.md) | Components, state, how servers are reached |
| [Versions and compatibility](./stability.md) | What an update never breaks, how the dashboard and the agents go together, how something is removed |
| [Known limits](./limitations.md) | What is planned, not supported or not verified |
| [Roadmap](./roadmap.md) | Where Keelson should go: logs and observability, security audits, automatic updates, teams |
| [Building on another machine](./build-on.md) | The design of `build.on`: where a build runs, how it reaches a database, how the image moves |
| [UI guidelines](./design.md) | Layout, wording and checks for dashboard screens |
| [Development](./development.md) | Building and testing each component |

## Examples

Complete files in [`examples/`](./examples), each starting with a comment saying what it shows. All of them pass `keelson-agent config validate --strict`.

| File | Shows |
|---|---|
| [`server.yaml`](./examples/server.yaml) | A server file: proxy, platform limits, connections, notifications |
| [`projects/shop.yaml`](./examples/projects/shop.yaml) | A Next.js service with PostgreSQL, a migration, staging on another server, previews, jobs |
| [`projects/web-image.yaml`](./examples/projects/web-image.yaml) | A public image behind a domain, a worker, a redirect |
| [`projects/static-site.yaml`](./examples/projects/static-site.yaml) | A static site built then published |
| [`projects/monorepo.yaml`](./examples/projects/monorepo.yaml) | An API, a static site and an extension from one repository, built on another machine |
| [`projects/web-extension.yaml`](./examples/projects/web-extension.yaml) | A signed browser extension served by a `files` service |
| [`projects/api-only.yaml`](./examples/projects/api-only.yaml) | An API and a queue consumer with Redis |
| [`projects/discord-bot.yaml`](./examples/projects/discord-bot.yaml) | Bots with no route, replaced in place |
| [`projects/sqlite-app.yaml`](./examples/projects/sqlite-app.yaml) | A SQLite service replaced in place |
| [`projects/game-server.yaml`](./examples/projects/game-server.yaml) | A raw TCP service published directly |
| [`projects/keelson-self.yaml`](./examples/projects/keelson-self.yaml) | The dashboard managing itself, a stopped service |
| [`reserved/`](./examples/reserved) | Files the loader refuses because they use planned features |
| [`prometheus/`](./examples/prometheus) | A scrape configuration and tested alert rules |
| [`fail2ban-caddy/`](./examples/fail2ban-caddy) | fail2ban filters for Caddy's JSON access log |
