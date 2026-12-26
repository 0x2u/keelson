<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/keelson-logo-dark.svg">
    <img src="docs/brand/keelson-logo-light.svg" alt="Keelson" width="300">
  </picture>
</h1>

<p align="center"><b>Deploy and run your apps on your own servers, from one console.<br>A deploy that goes bad rolls back by itself.</b></p>

<p align="center">
  <a href="https://github.com/0x2u/keelson/actions/workflows/ci.yml"><img src="https://github.com/0x2u/keelson/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://github.com/0x2u/keelson/releases"><img src="https://img.shields.io/github/v/release/0x2u/keelson" alt="Latest release"></a>
  <a href="https://0x2u.github.io/keelson/"><img src="https://img.shields.io/badge/docs-online-informational" alt="Documentation"></a>
</p>

<p align="center"><img src="docs/images/home.webp" alt="The Keelson console: every service by server, the controls and the log of the one that is down, the alarms." width="900"></p>

## Install

You need a Linux server with **Docker** and root access. Debian 12 and 13 are tested.

```bash
curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh
```

Open the link it prints and choose a password. Then:

1. Press **Use this machine**. Your server is ready.
2. Press **New project** and pick a template, a repository or an image. It deploys.
3. On the server's **Proxy** page, press **Enable the proxy**, then give the service a domain. It is live on HTTPS.

[Getting started](docs/getting-started.md) has every step, with your own domain and GitHub.

## What it does

- **Deploys safely.** A new version gets traffic only once it is healthy. If it fails, the old one keeps serving.
- **Deploys on push.** Connect GitHub: each push is built on your server. No registry needed.
- **Runs everything from one page.** Deploy, roll back, restart and read the log of any service, on any server.
- **Warns you.** Telegram, Slack or mail when a deploy fails, a site goes down or a disk fills up, with a link to the page to open.
- **Backs up your data.** PostgreSQL, MySQL, SQLite and volumes, encrypted, with restore tests.
- **Works as a team.** Accounts with roles, single sign-on, approvals.
- **Updates in one click.** The dashboard and the agents, with automatic rollback.

<p align="center"><img src="docs/images/deployment-rolled-back.webp" alt="A deployment that failed its health check: it stopped at the failing step and the previous version keeps serving." width="900"></p>

## How it works

A small **agent** on each server does the work: it deploys, checks, rolls back, backs up and sends alerts. The **dashboard** is where you give orders and see the result. If the dashboard is off, your sites keep running.

Each project is one YAML file. The dashboard writes it for you, and you can edit it by hand:

```yaml
schema: 2
project: shop
source: {repo: example/shop, branch: main}

services:
  web:
    kind: container
    build: {preset: nextjs}            # or your Dockerfile
    run: {port: 3000, health: {path: /api/health}}
    on: {push: {branches: [main]}}     # deploy on push
  db:
    kind: database
    engine: postgres
    managed: true
    backups: {schedule: "0 3 * * *", keep: 30}   # encrypted with your key

routes:
  - {host: shop.example.com, to: web}
```

A service can also be a static site, a scheduled job or a set of files. See the [examples](docs/examples).

## Is it for you?

**Yes**, if you are one person or a small team with a few Docker servers.

**No**, if you need Kubernetes, Docker Compose files or a large catalogue of apps. Look at Coolify, Dokploy or CapRover. For deploys over SSH with nothing left on the server, look at Kamal.

## Status

Keelson has one maintainer, who runs his own sites with it on Debian servers. Every change goes through automated tests, some against a real Docker engine.

Read these before you rely on it:

- [Known limits](docs/limitations.md): what it does not do, and what has not been tested on a real server.
- [Versions and compatibility](docs/stability.md): what an update never breaks.
- [Roadmap](docs/roadmap.md): what comes next.

## Documentation

**[0x2u.github.io/keelson](https://0x2u.github.io/keelson/)**

[Getting started](docs/getting-started.md) · [Everyday tasks](docs/everyday.md) · [Concepts](docs/concepts.md) · [Hosting](docs/hosting.md) · [Reference](docs/README.md#reference) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE)
