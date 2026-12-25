<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/keelson-logo-dark.svg">
    <img src="docs/brand/keelson-logo-light.svg" alt="Keelson" width="300">
  </picture>
</h1>

<p align="center"><b>Deploy apps to your own servers. If a deploy goes bad, it rolls back by itself.</b></p>

<p align="center">
  <a href="https://github.com/0x2u/keelson/actions/workflows/ci.yml"><img src="https://github.com/0x2u/keelson/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://github.com/0x2u/keelson/releases"><img src="https://img.shields.io/github/v/release/0x2u/keelson" alt="Latest release"></a>
  <a href="https://0x2u.github.io/keelson/"><img src="https://img.shields.io/badge/docs-online-informational" alt="Documentation"></a>
</p>

<p align="center"><img src="docs/images/home.webp" alt="The Keelson overview: what needs attention, the last 24 hours in five figures, then every project and server in a table." width="860"></p>

Keelson runs your Docker apps on your own Linux servers. You press **Deploy** or push to GitHub, and the new version only takes traffic once it passes its health check. A small agent on each server does the work, so your sites keep running even when the dashboard is down.

- **Safe deploys.** Health check first, then a watch period, then automatic rollback.
- **Push to deploy.** Connect GitHub and every push is built on your server. No registry.
- **Backups you can trust.** PostgreSQL, SQLite and volumes, encrypted, read back, restore-tested.
- **Everything in one dashboard.** Servers, projects, domains, secrets, logs, updates.
- **Plain files.** A project is one YAML file you can edit by hand.

> Built by one maintainer. [Status](#status) says what is verified, [Stability](docs/stability.md) what a release may change.

## Install

You need a Linux server with **Docker** and root access (Debian 12 or 13 tested).

```bash
curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh
```

Open the link it prints, choose a password, then:

1. Press **Use this machine**: the server is ready.
2. **New project**: *Start from a template* (Uptime Kuma, Vaultwarden, Memos…), a public repository as `owner/repo`, or an image such as `traefik/whoami:v1.10.3`. It deploys.
3. **Proxy, Enable the proxy**, then give the service a domain: one click on *Use <name>.sslip.io* or type your own. It is live on HTTPS.

On a server with a public address the link is already HTTPS (`https://203-0-113-5.sslip.io`, no DNS to set up). Add `--domain keelson.example.com` for your own domain, or `--private` to keep it on the machine (then use `ssh -L 3000:127.0.0.1:3000 you@server`). Updates are a button too. Details: [Getting started](docs/getting-started.md).

<p align="center"><img src="docs/images/deployment-rolled-back.webp" alt="A deployment that failed its health check: the pipeline stopped at the failing step and the previous version keeps serving." width="860"></p>

## A project is one file

```yaml
schema: 2
project: shop
source: {repo: example/shop, branch: main}

services:
  web:
    kind: container
    build: {preset: nextjs}            # or a Dockerfile, built on your server
    run: {port: 3000, health: {path: /api/health}}
    on: {push: {branches: [main]}}     # push to deploy
  db:
    kind: database
    engine: postgres
    managed: true
    backups: {schedule: "0 3 * * *", keep: 30}   # encrypted to your key

routes:
  - {host: shop.example.com, to: web}
```

Services can also be static sites, scheduled jobs and versioned files. More in [Configuration](docs/reference/configuration.md) and the [examples](docs/examples).

## Is it for you?

Keelson fits one operator running Docker hosts who wants each server to own its deploys, rollbacks and backups. If you want one-click app catalogues, Docker Compose or several users, look at Coolify, Dokploy or CapRover. If you want deploys over SSH with nothing left on the server, look at Kamal.

## Where it is going

Deploying is the part that works today. The aim is wider: to run a whole infrastructure from one dashboard, with no need to connect to a server to check it, update it or change its configuration. The [roadmap](docs/roadmap.md) lays it out in three layers (run, operate, provision).

## Status

Used on its author's own servers. The agent, the dashboard and the install and update paths have automated tests, including against a real Docker engine. Not yet verified on a real server: Linux distributions other than Debian, certificate renewal by ACME, GitHub Enterprise Server, S3 backups beyond MinIO, previews from a real pull request. [Known limits](docs/limitations.md) has the full list.

## Documentation

**[0x2u.github.io/keelson](https://0x2u.github.io/keelson/)**: [Getting started](docs/getting-started.md), [Concepts](docs/concepts.md), [Hosting the dashboard](docs/hosting.md), [Reference](docs/README.md#reference). Also [Contributing](CONTRIBUTING.md), [Security](SECURITY.md), [Changelog](CHANGELOG.md).

## License

[MIT](LICENSE)
