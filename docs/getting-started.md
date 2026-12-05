# Getting started

This page takes you from nothing to a running service in about fifteen minutes. You install the dashboard, connect a server, create a project from an image, then from a repository, and roll back. The words used here (project, service, environment, deployment) are explained in [Concepts](./concepts.md).

## What you need

- A Linux machine for the dashboard, with Docker and the compose plugin 2.24 or newer. A small VPS is enough.
- A Linux server to run your services, with systemd, Docker Engine, and an outbound HTTPS connection to the dashboard. Debian 12 and 13 are the tested systems.
- A domain name pointing at the dashboard machine, if the dashboard and the server are different machines. The server has to open the dashboard's address, and an address that only works through an SSH tunnel does not do.

You can use one machine for both to try Keelson. For anything real, run the dashboard on its own machine: it holds the credentials of every server.

## 1. Install the dashboard

On the dashboard machine, with a domain (its DNS record must already point at this machine, and ports 80 and 443 must be open):

```bash
curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh -s -- --domain keelson.example.com
```

Without `--domain` the dashboard only listens on `127.0.0.1:3000`. That is enough to look around from the same machine (or through `ssh -L 3000:127.0.0.1:3000 <machine>`), but it cannot connect other servers. Other options are `--dir` (default `/opt/keelson`) and `--version`.

The script installs the compose files, starts the dashboard, and prints a setup link that carries a one-time token (the part after `#` never leaves your browser). If you lose the output, the token is in the container log:

```bash
cd /opt/keelson && docker compose logs dashboard | grep "setup token"
```

## 2. First sign-in

Open the setup link the installer printed; with the plain address instead, enter the setup token. Then:

1. Choose the admin password (at least 12 characters).
2. Download the recovery file and keep it somewhere safe, away from this machine. It holds the master key that encrypts the credentials the dashboard stores.
3. Add a second factor (an authenticator app or a passkey), or skip it for now. You can do it later in *Settings, Security*.

More in [Hosting the dashboard](./hosting.md).

Home then lists what is left to do, in order: add a server, create the first project, and three optional steps (connect GitHub, protect sign-in, keep a backup copy). The list is worked out from what exists and goes away once the first project does.

## 3. Connect a server

Open *Servers*, *Add server*, then *Connect with one command* and press *Make the command*. It shows something like:

```bash
curl -fsSL https://keelson.example.com/install | sudo sh -s -- --code <one-time code> --name server-a
```

Run it as root on the server. It downloads the agent, creates a `keelson` account, and installs a systemd service. The agent opens one outbound HTTPS connection to the dashboard, so the server needs no open port. After a few seconds the server shows as online. The installer checks Docker before it uses the code and says what is missing if it stops.

Later, when a release is out, the dashboard carries the new agent and shows *Update available* on the server: **Update to vX.Y.Z** on its *Update* page replaces the agent in one click, without a command, and *Servers* has **Update N servers** for all of them. An agent installed before v0.7.0 is updated once with a command first, which sets this up ([Updating an agent](./reference/servers.md#updating-an-agent)).

The agent reads `/etc/keelson/config/server.yaml` and `/etc/keelson/config/projects.d/`. To serve a service on a public domain the server also needs a Caddy dedicated to Keelson: see [Reverse proxy](./reference/proxy.md#serve-services-on-a-domain).

## 4. A first project from an image

*Projects*, *New project*, *From an image*:

1. Image: `traefik/whoami:v1.10.3`.
2. Port: `80`. Leave the health path and the domain empty for now.
3. Name the project `whoami`, choose the server, review the file that will be written, and create it.

The dashboard writes `projects.d/whoami.yaml` on the server, and the first deployment starts. The deployment page shows its steps (source, build, before activate, activate, verify, live) as they run. Without a domain the service gets a port on the server (for example `127.0.0.1:8100`), shown on the service page. Open it on the server, or through an SSH tunnel:

```bash
ssh -L 8100:127.0.0.1:8100 <user>@<server>
```

The file the dashboard wrote is plain YAML you can edit in the *Configuration* tab or on the server. A project of one service looks like this:

```yaml
schema: 2
project: whoami
services:
  web:
    kind: container
    image: traefik/whoami:v1.10.3
    run: {port: 80}
```

## 5. A project from a repository

Under *Settings, Integrations* press *Connect GitHub*. The dashboard creates a private GitHub App with minimal permissions, you approve it once and install it on your repositories. GitHub calls the dashboard back over https, so this needs the `--domain` from step 1.

Then *New project*, *From a repository*: pick the repository, the branch and the server. Keelson looks at the repository, proposes the services it finds (a container with a Dockerfile or a [build preset](./reference/builds.md) for Node.js and static sites, a static site...), and shows the file it would write. Create it: the dashboard writes the project file, builds on the server and deploys. From then on each push to the branch deploys (`on: {push: ...}` in the file), and pull requests can get [previews](./reference/previews.md).

You can also write a project file by hand on the server, or paste one in *New project*, *Import a project file*, and deploy by tag from the dashboard or from CI with the [GitHub Action](./github-action.md).

## 6. Deploy another version and roll back

On the service page press *Deploy* and enter another tag, for example `v1.10.2`. The new container has to pass its health gate before it takes over. If it does not, or if the tag does not exist, the previous version keeps serving and the deployment shows the step where it stopped.

*Roll back* redeploys the most recent successful version that is not the one serving.

## Next

- Add a second factor if you skipped it, and download a copy of the dashboard's own state in *Settings, Backup*.
- Add a notification channel (a Telegram connection, for one) so you hear about a failed deployment or a service that is down: [Notifications](./reference/notifications.md).
- Declare a PostgreSQL `database` service to back it up on a schedule and test the restore: [Databases](./reference/databases.md).
- Read [Concepts](./concepts.md) and [Configuration](./reference/configuration.md), and [Known limits](./limitations.md) for what Keelson does not do yet.
