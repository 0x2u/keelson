# Concepts

Keelson has a small vocabulary. Every page of the documentation, every key of the files and every screen of the dashboard uses it the same way.

| Term | Meaning |
|---|---|
| **Server** | A machine with Docker and a Keelson agent. It has one file, `server.yaml`, for what belongs to the machine. |
| **Agent** | The `keelson-agent` binary on a server: deploys, health-gates, rolls back, runs jobs and backups, drives the proxy, sends alerts. |
| **Dashboard** | The web application that edits the agents' files and shows what they report. You sign in alone, or with [others](./accounts.md) who each have a role. |
| **Project** | What you own: its services, routes, secrets and environments, in one file. |
| **Service** | One thing of a project, with a *kind*: `container`, `static`, `files`, `job` or `database`. |
| **Environment** | A copy of the project: `production`, `staging`, one preview per pull request. |
| **Deployment** | One attempt to put a version of a service into service. |
| **Route** | A host that goes to a service, a redirect or an address. |
| **Connection** | A named link to something outside, `<type>/<name>` such as `telegram/ops`. |
| **Secret** | A write-only value a service receives as an environment variable. |

A service is identified by `project/service@environment` (the environment is `production` when left out), for example `shop/web@staging`. A name never changes: renaming is creating.

## Files

Two kinds of file, both starting with `schema: 2` and a `kind`:

- `server.yaml` (`kind: server`) describes the machine: the platform (proxy, shared PostgreSQL, build limits, what project files may ask for), the non-secret half of its connections, and where notifications go. See [Configuration](./reference/configuration.md#the-server-file).
- `projects.d/<project>.yaml` (`kind: project`) describes one project. The same file is copied as it is to every server that hosts a part of the project. See [Configuration](./reference/configuration.md#the-project-file).

Both live in the agent's configuration directory (`--config-dir`, default `/etc/keelson/config`). The agent applies a change without a restart, and `keelson-agent config validate` checks the files offline with the line of each problem. JSON Schemas for both are in [`docs/json-schema`](./reference/schemas.md).

## Project

A project has a name, optionally a `source` (a repository and a branch), `services`, `routes`, the names of its `secrets`, `environments`, and notification overrides. Everything a project declares is in its file; nothing about it is hidden in the dashboard.

## Services and their kinds

| Kind | What it is | A deployment does |
|---|---|---|
| `container` | A Docker container kept running: an API, a web service, a bot, a worker. | Builds or pulls the image, runs the steps, starts the new version, waits until it is healthy, moves the traffic, watches it, removes the old one. |
| `static` | A folder of files served by the proxy, versioned behind a `current` link. | Builds the files, stores them as a version, flips the link. No Docker at runtime. |
| `files` | Versioned files built and published: a browser extension, a release, an archive. | Runs the steps, publishes the result as a version. |
| `job` | A scheduled or on-demand run: an HTTP call, a container, a host command, a backup. | Records that the definition is in force; the scheduler runs it. |
| `database` | A data store with backups: PostgreSQL (managed on the platform, or an existing server) or a SQLite file (on a volume, or at a path on the server). | Makes sure the database exists and records the definition. |

A kind decides which keys exist. A service that is not one of these kinds, or a key the schema only reserves, is refused with a message that says so (see [Capabilities](#capabilities-implemented-and-planned)).

## Environments

`production` is implicit. Others are declared under `environments:` in the same file and may live on another server (`server:`), have their own triggers and routes, and patch services:

```yaml
schema: 2
project: shop
environments:
  production: {server: node-a}
  staging:
    server: node-b
    on: {push: {branches: [develop]}}
    routes: [{host: staging.shop.example.com, to: web}]
    services:
      web: {env: {FEATURE_FLAGS: all}}     # a patch merged over the project's service
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    run: {port: 3000, health: {path: /api/health}}
routes:
  - {host: shop.example.com, to: web}
```

An environment with `per: pull_request` is a template: each pull request gets its own generated environment, `pr-<number>`, removed when the pull request closes. See [Previews](./reference/previews.md).

## Deployments

A deployment is a record with a version, a status, steps and a log. Whatever the kind, it goes through the same steps (`source`, `before_build`, `build`, `before_activate`, `activate`, `verify`, `after_activate`, `live`), and ends `succeeded`, `failed`, `rolled_back`, `rollback_failed`, `cancelled` or `blocked`. A deployment starts from a trigger (`on:` in the file: a push, a tag, a pull request, a CI workflow), from the dashboard, from the API or from CI. **Rollback** redeploys what served before; **promote** deploys to another environment exactly what serves here, with no rebuild. See [Deployments](./reference/deployments.md).

## Routes

A route sends a host to a service, an ordered list of `static`/`files` services, a redirect, or an upstream address that is not a Keelson service. Routes belong to the project; an environment may replace them. The agent turns them into the configuration of Caddy, which gets the certificates. See [Reverse proxy](./reference/proxy.md).

## Connections

A connection is a named link to something outside the project: a Telegram bot, an S3 bucket, a registry, a group of variables. It has two halves. The non-secret fields (a chat id, a bucket name) are in `server.yaml`; the secret fields (a token, a key) are written once through the API and never read back. A service uses a connection with `uses:`; the connection's fields become environment variables in the service. See [Connections](./reference/connections.md).

## Secrets

A project lists the names of its secrets in `secrets:`; a service lists the ones it receives. Values are write-only, set per scope (server, project, environment, service) and the most precise scope wins. A service that uses a secret whose value changed is marked *stale* until it is redeployed. See [Environment variables and secrets](./reference/environment.md).

## Servers

A server is reached by the dashboard in one of two ways: the agent dials out to the dashboard (the default, nothing listens on the server), or the dashboard connects to the agent over mutual TLS. A laptop can connect as a server that only builds. See [Servers](./reference/servers.md) and [Agents that connect out](./reference/relay.md).

## Capabilities: implemented and planned

The schema is wider than what the agent runs today. `keelson-agent capabilities` prints the registry: each extension point (a kind of service, a probe, a trigger, a publication target, a database engine, a source provider...) is either **I** (implemented: the loader accepts it and the agent runs it) or **R** (reserved, shown as *Planned* in the dashboard: the name and the shape are kept free, and the loader refuses it with a message that says so). A reserved entry is never a fake behaviour. The reserved ones are listed in [Known limits](./limitations.md).
