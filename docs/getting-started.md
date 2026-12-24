# Getting started

This page takes you from nothing to a running service in about ten minutes: install the dashboard, make a server of the machine it runs on, deploy an image, put it on your domain, then deploy from a repository and roll back. The words used here (project, service, environment, deployment) are explained in [Concepts](./concepts.md); you do not need them to follow along.

## What you need

- One Linux machine with **systemd**, **Docker Engine** with the compose plugin 2.24 or newer, and root access. A small VPS is enough. Debian 12 and 13 are the tested systems.
- For your own domain: a DNS record you can edit.

Which setup fits you?

| You want | Do this |
|---|---|
| Try Keelson, or run a few apps on one machine | Install with no option on a server with a public address, press **Use this machine**, then **Enable the proxy**. Steps 1 to 5. |
| A dashboard on its own domain, apps on other servers | Install with `--domain keelson.example.com` (or change the address later in *Settings, Address*), then connect each server with one command (step 3). |
| GitHub push-to-deploy | The dashboard needs a public HTTPS address so GitHub can call it: the default address or `--domain` (step 6). A public repository needs no GitHub connection, but is deployed by hand. |

## 1. Install the dashboard

On the machine, as root:

```bash
curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh
```

With no option, a machine that has a public address is served over HTTPS at `<a-b-c-d>.sslip.io` (for 203.0.113.5, `203-0-113-5.sslip.io`): a public DNS service that answers with the address in the name, so the certificate comes with no DNS to set up. Ports 80 and 443 must be open. For your own domain add `--domain keelson.example.com` (its DNS record must already point at this machine), or move there later in *Settings, Address*. `--private` keeps the dashboard on this machine only.

The script installs the compose files in `/opt/keelson`, starts the dashboard, installs the helpers that let the dashboard update itself and use this machine as a server, and prints a link with a one-time setup token. With `--private` (or when the machine has no public address) the dashboard listens on `127.0.0.1:3000` only: on a remote machine, open a tunnel first, then the link.

```bash
ssh -L 3000:127.0.0.1:3000 you@server
```

If you lose the output, the token is in the container log (`cd /opt/keelson && docker compose logs dashboard | grep "setup token"`). Other options are `--dir` (default `/opt/keelson`) and `--version`. More in [Hosting the dashboard](./hosting.md).

## 2. First sign-in

Open the link. Then:

1. Choose the admin password (at least 12 characters).
2. Download the recovery file and keep it somewhere safe, away from this machine. It holds the master key that encrypts the credentials the dashboard stores.
3. Add a second factor (an authenticator app or a passkey), or skip it for now. You can do it later in *Settings, Security*.

The home page then lists what is left to do, in order: add a server, create the first project, and three optional steps. The list goes away once the first project exists.

![The home page after setup: Use this machine as a server, then the Get started checklist.](./images/first-run.webp)

## 3. Add a server

**This machine.** Press **Use this machine as a server** on the home page. Keelson installs its agent here, as a systemd service running under its own `keelson` account, and connects it to the dashboard. It takes a few seconds. This gives the agent access to Docker on this machine, which is why it asks for your unlock when step-up is on.

**Another machine.** *Servers, Add server, Connect with one command*, then *Make the command*. Run what it shows as root on the other machine:

```bash
curl -fsSL https://keelson.example.com/install | sudo sh -s -- --code <one-time code> --name server-a
```

It downloads the agent, creates a `keelson` account and installs a systemd service. The agent opens one outbound HTTPS connection to the dashboard, so that server needs no open port. This needs the dashboard to have a public HTTPS address (step 1 with `--domain`). If the machine is reachable by SSH you can also use *Add server* over SSH.

The server shows as online after a few seconds.

![The Servers page: each server with its state, agent version, load, memory and disk.](./images/servers.webp)

Later, when a release is out, *Update available* appears on it and **Update to vX.Y.Z** replaces the agent in one click, while *Servers* has **Update N servers** for all of them. An agent installed before v0.7.0 is updated once with a command first, which sets this up ([Updating an agent](./reference/servers.md#updating-an-agent)).

## 4. A first project

*Projects, New project* has four doors: **Start from a template** (a few well-known apps, each from one pinned image with its data in a volume: [Templates](./templates.md)), **From a repository** (a public one as `owner/repo`, no GitHub connection needed, deployed from its service page), **From an image**, and **Import a project file**. To follow along, use *From an image*:

1. Image: `traefik/whoami:v1.10.3`.
2. Port: `80`. Leave the health path and the domain empty for now.
3. Name the project `whoami`, choose the server, review the file that will be written, and create it.

The dashboard writes `whoami.yaml` on the server, and the first deployment starts. The deployment page shows its steps (source, build, before activate, activate, verify, live) as they run. Without a domain the service gets a port on the server (for example `127.0.0.1:8100`), shown on the service page. Open it on the server, or through an SSH tunnel:

```bash
ssh -L 8100:127.0.0.1:8100 you@server
```

The file the dashboard wrote is plain YAML you can edit in the *Configuration* tab or on the server:

```yaml
schema: 2
project: whoami
services:
  web:
    kind: container
    image: traefik/whoami:v1.10.3
    run: {port: 80}
```

## 5. Put it on a domain

Open the server's *Proxy* tab and press **Enable the proxy**. Keelson starts a Caddy container on that server (host network, ports 80 and 443) that gets and renews certificates by itself, and keeps it running. If something else already uses port 80 or 443, it says which one and how to free it.

Then give the service a domain: on the project's *Routes* tab add a route with your host, for example `whoami.example.com`, pointing at `web`. On a machine served at its generated address (`<a-b-c-d>.sslip.io`) the domain field offers `web-whoami.<a-b-c-d>.sslip.io`: one click, HTTPS, no DNS. For your own host, create a DNS `A` record that points at the server's public address. Once it resolves, the service answers on HTTPS. The *Proxy* tab shows each route and whether Caddy serves exactly what the agent generates.

On the machine that runs the dashboard over HTTPS, the dashboard's own Caddy already holds ports 80 and 443. *Enable the proxy* finds it answering, leaves it running and only tells the agent to drive it; the dashboard's address stays one of its routes. More in [Reverse proxy](./reference/proxy.md).

## 6. A project from a repository

Under *Settings, Integrations* press *Connect GitHub*. The dashboard creates a private GitHub App with minimal permissions, you approve it once and install it on your repositories. GitHub calls the dashboard back over HTTPS, so this needs the `--domain` from step 1.

Then *New project, From a repository*: pick the repository, the branch and the server. Keelson looks at the repository, proposes the services it finds (a container with a Dockerfile or a [build preset](./reference/builds.md) for Node.js and static sites, a static site...), and shows the file it would write. Create it: the dashboard builds on the server and deploys. From then on each push to the branch deploys (`on: {push: ...}` in the file), and pull requests can get [previews](./reference/previews.md).

You can also write a project file by hand on the server, or paste one in *New project, Import a project file*, and deploy by tag from the dashboard or from CI with the [GitHub Action](./github-action.md).

## 7. Deploy another version and roll back

On the service page press *Deploy* and enter another tag, for example `v1.10.2`. For a service built from a GitHub repository the dialog lists the latest commits of the branch and starts on the newest: press *Deploy*, or pick another commit. The new container has to pass its health gate before it takes over. If it does not, or if the tag does not exist, the previous version keeps serving and the deployment shows the step where it stopped.

*Roll back* redeploys the most recent successful version that is not the one serving.

## Keeping it up to date

*Settings, About* shows when a newer release is out. **Update to vX.Y.Z** copies the dashboard's database, pulls the new version and restarts it, and goes back by itself if the new version does not start. Then *Servers, Update N servers* updates every agent. Nothing to type.

## Next

- Add a second factor if you skipped it, and download a copy of the dashboard's own state in *Settings, Backup*.
- Add a notification channel (a Telegram connection, for one) so you hear about a failed deployment or a service that is down: [Notifications](./reference/notifications.md).
- Declare a PostgreSQL `database` service to back it up on a schedule and test the restore: [Databases](./reference/databases.md).
- Read [Concepts](./concepts.md) and [Configuration](./reference/configuration.md), and [Known limits](./limitations.md) for what Keelson does not do yet.
