# Concepts

The words used in the dashboard, the files and this documentation. They mean the same thing everywhere.

| Word | Meaning |
|---|---|
| **Server** | A machine with Docker and a Keelson agent. |
| **Agent** | The program on each server that does the work: deploys, checks, rolls back, backs up, sends alerts. |
| **Dashboard** | The website where you give orders and see the result. |
| **Project** | One of your apps: its services, domains and secrets, in one file. |
| **Service** | One part of a project: a website, a database, a job. |
| **Environment** | A copy of the project: `production`, `staging`, or one per pull request. |
| **Deployment** | One attempt to put a version in service. |
| **Route** | A domain that leads to a service. |
| **Connection** | A link to something outside, such as a Telegram bot or an S3 bucket. |
| **Secret** | A value a service receives that nobody can read back. |

A service is written `project/service@environment`, for example `shop/web@staging`. Without an environment, it is `production`.

Names cannot be changed. To rename, create a new one.

## Services

| Kind | What it is | What a deployment does |
|---|---|---|
| `container` | A website, an API, a bot, a worker | Starts the new version, checks it, moves the traffic, removes the old one |
| `static` | A static website | Builds the files and switches to them at once |
| `files` | Files to publish: a release, a browser extension | Publishes a new version of the files |
| `job` | A task on a schedule or on demand | Records the new definition |
| `database` | PostgreSQL, MySQL, a SQLite file, or a volume to back up | Makes sure it exists and records its backups |

## Environments

`production` always exists. You add others in the project's file, and they can run on another server:

```yaml
schema: 2
project: shop
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    run: {port: 3000, health: {path: /api/health}}
routes:
  - {host: shop.example.com, to: web}
environments:
  production: {server: node-a}
  staging:
    server: node-b
    on: {push: {branches: [develop]}}
    routes: [{host: staging.shop.example.com, to: web}]
    services:
      web: {env: {FEATURE_FLAGS: all}}     # only what differs
```

An environment can also be a model for pull requests: each one gets its own copy, removed when it closes. See [Previews](./reference/previews.md).

## Deployments

A new version gets traffic only after its health check passes. If it fails, the version before it keeps serving.

- **Roll back** puts the previous version in service again.
- **Promote** puts in another environment exactly what serves here, with no new build.

A deployment starts from a push, a tag, a pull request, a CI job, the dashboard or the API. [Every step](./reference/deployments.md).

## Files

Two kinds of YAML file, on the servers, in `/etc/keelson/config`:

- **`server.yaml`** describes the machine: the proxy, the limits, the connections, the alerts.
- **`projects.d/<project>.yaml`** describes one project. Copy the same file to every server that runs a part of it.

Edit them in the dashboard or by hand. A change applies without a restart, and a file with an error is refused: the last good one stays in force. [Every key](./reference/configuration.md).

## Connections and secrets

A **connection** has a public half (a chat number, a bucket name) in `server.yaml`, and a secret half (a token, a key) that you write once. A service gets both as environment variables with `uses:`. [Types](./reference/connections.md).

A **secret** can be set for the server, a project, an environment or one service. The most precise one wins. A service whose secret changed is marked *stale* until you redeploy it. [How to set them](./reference/environment.md).

## Servers

By default the agent calls the dashboard, so the server opens no port. The dashboard can also call the agent, with certificates on both sides. A laptop can join too, only to build. [Servers](./reference/servers.md).

## Planned features

The file format already reserves names for features that do not exist yet. The agent refuses them with a clear message, and the dashboard shows them as *Planned*. `keelson-agent capabilities` lists them all. [Known limits](./limitations.md#planned-features).
