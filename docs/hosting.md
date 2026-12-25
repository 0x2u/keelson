# Hosting the dashboard

The dashboard is a website that runs as one container on its own server and reaches your agents over the network. It holds credentials for every agent and can deploy to them, so it is the most sensitive thing you expose. This page covers running it, reaching agents and locking it down.

## Run it

`deploy/install.sh` is attached to every release:

```bash
curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh -s -- --domain keelson.example.com
```

It needs Docker with the compose plugin (2.24 or newer). It writes `compose.yaml` (and a `Caddyfile` when you give a domain) to `/opt/keelson` (`--dir` changes that), starts the image `ghcr.io/0x2u/keelson-dashboard` (`--version v0.1.0` pins it), and prints the address and the setup token.

**The address.** With no option, the installer looks for this machine's public IPv4 address. When it has one, the dashboard is served over HTTPS at `<a-b-c-d>.sslip.io` (for 203.0.113.5, `203-0-113-5.sslip.io`): sslip.io is a public DNS service that answers with the address written in the name, so a real certificate is issued with no DNS to set up. Ports 80 and 443 must be open; if they are not, or no certificate comes in time, the installer says what to open, and the dashboard stays reachable on `127.0.0.1:3000` meanwhile. With no public address, or with 80, 443 or 2019 in use, it falls back to `--private`.

- `--domain keelson.example.com` serves it at your own name instead (its DNS record must already point at this machine).
- `--private` keeps the dashboard on this machine only: it listens on `127.0.0.1:3000` and cookies are allowed over plain http. Reach it through an SSH tunnel. A dashboard reached that way cannot connect another server, because the command it shows carries its address.
- A later run never changes how an existing install is served: **Settings, Address** moves it to a domain of yours (it shows the DNS record to create, checks it, switches, and goes back to the old address by itself if the new one does not answer).

The Caddy that serves the dashboard is the one Caddy of the machine: when this machine is made a server (*Use this machine*), the agent drives it and the dashboard's own address stays one of its routes (the project `keelson`, written for you, which Settings, Address keeps up to date). A service created with no domain on a generated address can have `<service>-<project>.<a-b-c-d>.sslip.io`: the domain field offers it.

For tests without Internet: `KEELSON_PUBLIC_IP=203.0.113.5` skips the probes and `KEELSON_TLS_INTERNAL=1` makes Caddy use its own certificate authority.

Running the script again updates the install and changes nothing else (`.env` is only written when absent, or for a value you pass again). Compose files come from the release being installed, so image and files match. Three variables help when testing: `KEELSON_IMAGE` (a local image, no pull), `KEELSON_PORT` and `KEELSON_RELEASE_URL`.

**First run.** With no `KEELSON_DASHBOARD_KEY` and no `KEELSON_ADMIN_PASSWORD_HASH`, every page redirects to `/setup`, and `/api/*` and `/install` answer 503. While nothing is set up, the container log prints `Keelson setup token: <token>` at each start. The token is 24 random bytes, kept only as a SHA-256 for 24 hours. Each start voids the previous token, and setting the password consumes it. Wrong tokens are throttled like wrong passwords.

Enter the token with a password of 12 or more characters. Setup then opens your session and shows the recovery file (`keelson-recovery.txt`: the master key, and what to do with it). You must download it before *Continue*. After that you are offered a second factor.

The master key is generated into `/data/master.key` (mode 0600), and the database never starts without it when it holds encrypted data. The password hash is kept in the database. Environment variables win. With `KEELSON_ADMIN_PASSWORD_HASH` set there is no setup and the stored password is ignored. With `KEELSON_DASHBOARD_KEY` set no key file is made and no recovery file is offered. A copy downloaded from *Settings → Backup* leaves out the master key, the password hash and the setup state, so a restored dashboard asks for a new password.

A generated key beside the database means that anyone who can read the volume can read the stored server credentials. For a stricter setup, keep the key out of the volume: put it in `KEELSON_DASHBOARD_KEY` (from a secret manager or a root-only file) and treat the recovery file only as your own copy.

To run the image yourself, or to change anything, use the same image the compose file uses, with the variables below in an env file:

```bash
docker run -d --name keelson-dashboard --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  --env-file keelson-dashboard.env \
  -v keelson-dashboard-data:/data \
  ghcr.io/0x2u/keelson-dashboard:latest
```

Put a reverse proxy that terminates TLS in front of it (Caddy, Cloudflare or your own). The compose file reads an optional `dashboard.env` beside it for these. `keelson-dashboard.env`:

```bash
KEELSON_DASHBOARD_KEY=...            # pnpm run generate-key: 64 hex characters
KEELSON_ADMIN_PASSWORD_HASH=...      # pnpm run hash-password: 12+ characters
KEELSON_PUBLIC_URL=https://keelson.example.com   # needed for passkeys
KEELSON_TRUST_PROXY=true             # you are behind a reverse proxy that sets X-Forwarded-For
KEELSON_REQUIRE_2FA=true             # recommended once you have set up a second factor
# KEELSON_ALLOWED_IPS=203.0.113.7, 10.0.0.0/8
```

| Variable | Meaning |
|---|---|
| `KEELSON_DASHBOARD_KEY` | Master key. Encrypts the agents' tokens and secrets at rest and signs sessions. **If you lose it, the stored credentials are unreadable** and you re-add every server. Keep a copy in a password manager, apart from the data volume. |
| `KEELSON_ADMIN_PASSWORD_HASH` | scrypt hash of the operator password. Changing it signs every session out. |
| `KEELSON_PUBLIC_URL` | The https address the dashboard is served at. Connecting GitHub (GitHub calls the dashboard back over https), passkeys (bound to its host name) and the connect command of a server all need it. `http://localhost` also works, for development. With the install script, `--domain` sets it: run the script again with `--domain` on an installed dashboard. Behind your own proxy, put it in `dashboard.env` beside `compose.yaml` and run `docker compose up -d` there. |
| `KEELSON_TRUST_PROXY` | Read the client address from `X-Forwarded-For`. Set it **only** behind a proxy that overwrites that header. Without it every client shares one login-throttle bucket, so someone can lock you out by failing five times. |
| `KEELSON_TRUSTED_HOPS` | With `KEELSON_TRUST_PROXY`, how many proxies sit in front of the dashboard (1 by default; 2 for Cloudflare in front of a reverse proxy). The address is read from the **right** of `X-Forwarded-For`, that many entries in. What a client writes at the left is never trusted, so it cannot pick its own throttle bucket or get past `KEELSON_ALLOWED_IPS`. |
| `KEELSON_CLIENT_IP_HEADER` | A header your proxy sets to the real address and overwrites (`CF-Connecting-IP` behind Cloudflare). Takes precedence over `X-Forwarded-For`. |
| `KEELSON_REQUIRE_2FA` | A session opened with the password alone may only reach the page where a second factor is set up; everything else needs a session that went through one. |
| `KEELSON_ALLOWED_IPS` | Addresses and CIDR ranges allowed to reach the dashboard at all (everything else gets 403). Needs `KEELSON_TRUST_PROXY=true`; the dashboard refuses to serve rather than guess when it is missing. |
| `KEELSON_DASHBOARD_DATA_DIR` | Database directory (`/data` in the image). |
| `KEELSON_AGENT_BIN_DIR` | Where the agent binaries are that the dashboard installs on servers (`/app/agent-bin` in the image). |
| `KEELSON_RUN_DIR` | Where the dashboard and the host's updater exchange files (`/run/keelson`, mounted by the compose file). See [One-click update](#one-click-update). |
| `KEELSON_INSECURE_COOKIES` | Local plain-http use only: drops the `Secure` flag and HSTS. It has no effect when `KEELSON_PUBLIC_URL` is an https address (the cookie is always Secure then), so the compose file can set it for its loopback default. |
| `KEELSON_UPDATE_CHECK` | `off` stops the daily request to `api.github.com` that finds out the latest release for the *Update available* notice (on by default; see [Upgrading](#upgrading)). |
| `KEELSON_STEP_UP` | `on` makes sensitive changes ask for the password and the second factor again (the padlock in the top bar; see the security notes below). Off by default. |

First sign-in: open the site, sign in with the password, then go to **Settings, Security** and set up an authenticator app and/or a passkey. Keep the recovery codes somewhere safe. Each works once.

## Lost password

There is no "forgot password" screen, and the password is stored as a hash that cannot be read back. `KEELSON_ADMIN_PASSWORD_HASH` always wins over the password chosen at setup (the dashboard reads the variable first, then the stored one), so you reset it from the server:

1. On any machine with Node 24 and a checkout of this repository, run `pnpm install` then `pnpm run hash-password` in `dashboard/`. It reads a new password (12 or more characters) without echo and prints `KEELSON_ADMIN_PASSWORD_HASH=…`. The image does not carry this script.
2. Put that line in `dashboard.env` beside `compose.yaml` (`/opt/keelson` with the install script) and run `docker compose up -d` there.
3. Sign in with the new password. Changing the variable signs every session out.

The master key and the data volume are untouched, so servers, tokens and settings are still there. Any authenticator app or passkey you set up still applies. If you lost those too, use a recovery code.

## What to back up

The `/data` volume holds the server registry (encrypted), the second factors and the audit log. Without it you re-add your servers and set the second factor up again. With it you also need `KEELSON_DASHBOARD_KEY`, or the credentials inside are unreadable. Your projects' files, deployments, services and databases are not stored there. They stay on the servers.

**Automatic copies** in *Settings → Backup*: choose one of your servers, how often (every day, 6 hours or hour) and how many copies stay. The dashboard sends it a copy, which that server encrypts with its [backup key](./reference/databases.md) and stores where its own backups go, as `_dashboard/<name>-<YYYYMMDDTHHMMSSZ>.db.gz.age`. Pick a server whose backups go to an `s3` connection: a copy on the disk of a server is lost with it. The first copy is made at once, which proves the key and the destination. A copy that fails is tried again every hour; when the destination is what fails, that server tells its channels (`job.failed`, once a day, then `job.recovered`). The agent must be of this release or newer.

**Download a copy** in *Settings → Backup* (it asks you to unlock first when `KEELSON_STEP_UP=on`). It is a consistent copy of the database (`VACUUM INTO`) without the master key, the sessions, the login failures or the pending GitHub App states. It is streamed to you and deleted from the server afterwards. It holds credentials encrypted under `KEELSON_DASHBOARD_KEY`, so keep the key somewhere else. *Settings → Backup* and the Settings overview say when the last copy was taken and flag one older than 30 days.

The image also holds the agent binaries (`/app/agent-bin`, found through `KEELSON_AGENT_BIN_DIR`). When you add a server by SSH the dashboard uploads that exact version and checks its SHA-256 on the server, so nothing is downloaded and dashboard and agent match. Outside Docker, build the binaries with `scripts/build-agent.sh` and point `KEELSON_AGENT_BIN_DIR` at the output.

The SSH login you type when adding a server is used for that one request and never stored. The dashboard needs to reach the server's SSH port and, afterwards, the agent's port (7443 by default). The installer can open that port in ufw for the dashboard's address.

## Upgrading

Back up, update the dashboard, then update each server's agent.

1. **Back up.** *Settings → Backup* downloads a copy of the database (see [What to back up](#what-to-back-up)). Keep the recovery file with your master key too.
2. **Update the dashboard.** With the [one-click update](#one-click-update) set up, press **Update to vX.Y.Z** in *Settings* (it copies the database itself, so step 1 is only needed without it). Otherwise, on the machine that hosts it, run the install command of the release you want:

   ```bash
   curl -fsSL https://github.com/0x2u/keelson/releases/download/vX.Y.Z/install.sh | sudo sh -s -- --version vX.Y.Z
   ```

   The command is the same with or without a domain. It keeps the data volume, the master key, the settings in `.env` (and `dashboard.env`) and the domain. A changed compose file is replaced, and the old one is kept as `compose.yaml.old`. A newer release upgrades the database's schema in place, and an older one cannot read the result. So before each update of a running dashboard the script **copies the database** to `/opt/keelson/backups/dashboard-<date>.db` (mode 0600, the last three are kept). If the copy fails it says so and goes on, which is why step 1 comes first. The release notes list what changed.
3. **Update each server's agent.** On *Servers*, **Update N servers** updates every server that can do it with one click, one after the other; or press **Update to vX.Y.Z** on a server's **Update** page. The agent restarts, running containers and the proxy are not touched, and the previous version is put back by itself if the new one does not answer. This needs the agent's own updater, which `keelson-agent install` sets up from v0.7.0: an older agent is updated **once** the long way (a command to run on a server that connects out, a wizard for a server added over SSH), which installs the updater, and every later update is a click. See [Updating an agent](./reference/servers.md#updating-an-agent). Servers keep running their services while the agent is updated.

**Downgrades are not supported.** The new version may already have changed the database's schema. To go back, restore the copy taken before the update (the one the script printed, or your download from *Settings → Backup*; see [Restore the dashboard](#restore-the-dashboard)) and run the install command with the previous `--version`.

**Pin the version in production.** `KEELSON_VERSION` in `/opt/keelson/.env` is the release the dashboard runs, and the install command with `--version` writes it. The default, `latest`, moves the next time `docker compose pull` runs. Use a fixed `vX.Y.Z` and update when you decide to.

**Update available.** Once a day the dashboard asks `api.github.com` for the latest release and shows *Update available* in *Settings* when yours is older. The request carries the dashboard's IP address and a User-Agent with the dashboard version, and nothing else. Set `KEELSON_UPDATE_CHECK=off` (in `dashboard.env`, then `docker compose up -d`) to make no outbound call at all.

### One-click update

When the host runs the updater, *Settings → About* offers **Update to vX.Y.Z** next to *Update available*. It asks for the unlock like the other dangerous actions when `KEELSON_STEP_UP=on`, then shows the progress: *Restarting…* while the dashboard is down (about a minute), then *Updated to vX.Y.Z*, or the reason it failed.

**What it needs.** A host with systemd, Docker and root, and a dashboard pinned to a release (`KEELSON_VERSION=vX.Y.Z` in `/opt/keelson/.env`, see above). With `latest` the updater refuses and tells you to pin a version. Without the updater the page shows the command of step 2 instead, and the button never appears. `KEELSON_UPDATE_CHECK=off` turns all of this off.

**Enabling it on an existing install.** Run the install command of a release that has it, once, with `sudo`:

```bash
curl -fsSL https://github.com/0x2u/keelson/releases/download/vX.Y.Z/install.sh | sudo sh -s -- --version vX.Y.Z
```

It adds `/opt/keelson/update.sh`, the folder `/opt/keelson/run` (mounted in the dashboard container at `/run/keelson`) and two systemd units, `keelson-update.path` and `keelson-update.service`, and says so. Without root or without systemd it says that the updater is not set up and why, and the dashboard works as before. Run the command again without `--version` and the updater is installed or repaired the same way; it needs a release that ships `update.sh` (a pinned older release does not: the script says so and carries on).

**What happens.** The dashboard writes `run/update-request.json`, the path unit starts `update.sh`, and it does what step 2 does for that version: copy the database to `/opt/keelson/backups`, pull the images, restart. The progress is in `run/update-status.json` and the full output in `/opt/keelson/update.log`. Only one update runs at a time, and the request is deleted before anything else, so a failing update does not repeat.

**Automatic rollback.** If the installer fails or the new dashboard is not healthy within about a minute, `update.sh` stops the stack, puts back `.env` and the compose files, restores the database copy it made in this run, and starts the previous version again from the image already on the machine (nothing is pulled). Settings then shows *Rolled back to vX: <cause>*. If even that fails the status says *failed*, with the cause of both, and `docker compose up -d` in `/opt/keelson` is what to try after reading `update.log`. A rollback only restores the database when the dashboard was replaced, and says when no copy could be made.

**Security.** The dashboard container stays as locked down as before: read-only, no capabilities, no `docker.sock`. The only thing it can do is write one small file into `run/`. The host treats that file as untrusted: it reads nothing but the `version` string, which must be a plain `vX.Y.Z` strictly newer than the pinned one (no downgrade, no prerelease, no other text, never part of a command), and it downloads `install.sh` from `github.com/0x2u/keelson/releases` for that version. So the dashboard can ask for a newer published release of this project by its number, and nothing else; the host validates it and does the work. The dashboard itself only accepts the latest release it found in its daily check. Anyone who can write in `/opt/keelson/run` can do the same, so keep that folder to the dashboard's user and root (install.sh creates it that way). Like the install command, `install.sh` and `update.sh` are fetched over https from the release and are not signed.

## Use this machine as a server

Run as root on a machine with systemd, `install.sh` also sets up what the dashboard needs to make the machine it runs on its first server, in one click. After setup, the first page (and *Servers → Add server*) offers **Use this machine as a server**: it installs the Keelson agent on this machine as a service and connects it to the dashboard, with nothing opened to the internet. Docker must be installed on the machine. The server appears under the machine's hostname. Any other server is still added with the command of *Add server*, which works from anywhere the dashboard's address does (see [Run it](#run-it)).

**What it adds.** Beside `update.sh`, the install puts `/opt/keelson/connect.sh` and two more systemd units, `keelson-connect.path` and `keelson-connect.service`, and writes `"connect": true` into `run/updater.json`, which is how the dashboard knows to offer the button. An install made before gets them by running the install command of a release that has them once (the same command as for [One-click update](#one-click-update)); without root or systemd the button is not offered and *Add server* shows the command as before.

**What happens.** The button asks for the unlock like adding a server does when `KEELSON_STEP_UP=on`. The dashboard makes a single-use enrolment code and writes `run/connect-request.json`, holding the code and the time. The path unit starts `connect.sh`, which downloads `/install` from the dashboard and runs it with `--code` and `--name <hostname>`, exactly what the command of *Add server* does by hand. The agent starts, dials the dashboard and enrols with the code. The progress is in `run/connect-status.json` (`running`, `done` or `failed`, with the phase and a message) and the full output in `/opt/keelson/connect.log`, which never holds the code. The page shows *Waiting for the host…*, *Installing the agent as <name>…*, *Agent installed. Waiting for it to connect…*, then the server, or the host's message when it failed. Only one of an update and a connection runs at a time (they share one lock), and the request is deleted before anything else, so a failing run does not repeat.

**Where it connects.** The address is built by the host from `/opt/keelson/.env`, never taken from the request: `http://127.0.0.1:<KEELSON_PORT>` (3000 unless you set it), or `https://<KEELSON_DOMAIN>` when the install has a domain, because it then publishes nothing on the loopback address.

**It refuses** (and says why in the page) when an agent is already installed on the machine (`/etc/keelson` or the `keelson-agent` service exists), when Docker is missing, or when another update or connection is running.

**Security.** As for the update, the dashboard container only writes one small file into `run/`, and the host treats it as untrusted: it reads nothing but the `code` string, which must be 32 characters of `A-Z a-z 0-9 - _`, the shape of the codes the dashboard makes, and passes nothing else from the file to any command. The code is single-use and expires after 30 minutes. What the click grants is what any server grants: the agent runs containers on the machine (it is in the `docker` group, which is root-equivalent), and this dashboard directs it. So a dashboard that runs on a machine and manages that same machine can reach the machine itself; that is why the button needs the unlock. Whoever can write a request file there can only get this machine enrolled in this dashboard, once, and only while no agent is installed.

## Restore the dashboard

You can restore from a copy downloaded in *Settings → Backup*, one a server kept (open it with that server's backup key first: `age -d -i key.txt dashboard-….db.gz.age | gunzip > keelson-dashboard.db`), or one the update script left in `/opt/keelson/backups`, on this machine or a new one. The copy holds your servers' credentials **encrypted with the master key, and the key is not in it**. Without the key the dashboard starts but reports itself unhealthy (`/api/health` answers 503) and a server's card says its credentials cannot be read. The key is in your recovery file (`keelson-recovery.txt`, the line `KEELSON_DASHBOARD_KEY=…`), or in `master.key` of the data volume of the machine that made the copy.

1. On a new machine, install the dashboard as usual (`install.sh`), but **do not complete the setup page**, then stop it: `cd /opt/keelson && docker compose down`. (The volume is `keelson_data`; `docker volume ls` shows it if you used another `--dir`.)
2. Put the master key and the copy in the volume. Run this next to the copy, with `KEY` the 64 characters from the recovery file and `FILE` the name of the copy:

   ```bash
   KEY=...; FILE=keelson-dashboard-20261102-120000.db
   docker run --rm -e KEY -e FILE -v keelson_data:/data -v "$PWD":/in alpine sh -c '
     rm -f /data/dashboard.db-wal /data/dashboard.db-shm
     printf "%s\n" "$KEY" > /data/master.key && chmod 600 /data/master.key
     cp "/in/$FILE" /data/dashboard.db
     chown 1000:1000 /data/master.key /data/dashboard.db'
   ```

   If you keep the key in `KEELSON_DASHBOARD_KEY` instead, put it in `dashboard.env` and leave out the `master.key` line.
3. `docker compose up -d`. Every server, token and setting is back. The copy leaves out sessions and the setup password, so the first visit asks for a **new setup token** (printed in `docker compose logs dashboard`) and a new password.

## If you lose the master key

Without the key the stored credentials of your servers cannot be read, and nothing can bring them back. You lose the server registry (tokens, deploy secrets, certificates and keys), the authenticator secret, the secrets of every connection of the library stored here (GitHub, Cloudflare and the ones you assigned to servers) and the webhook secret. Your services, databases and backups live on the servers and keep running.

To start over:

1. `cd /opt/keelson && docker compose down`, then delete the database from the volume (and the stale key file, if there is one you cannot match with a recovery file):

   ```bash
   docker run --rm -v keelson_data:/data alpine sh -c 'rm -f /data/dashboard.db /data/dashboard.db-wal /data/dashboard.db-shm /data/master.key'
   ```
2. `docker compose up -d`, open the address with the new setup token from the log, choose a password and **download the new recovery file**.
3. Connect each server again. A server that connects out no longer has a credential the dashboard knows, so its agent stops by itself. On the server run `sudo keelson-agent uninstall` (the services keep running; the files stay in `/etc/keelson` unless you add `--purge`), then use *Servers → Add server → Connect with one command* and run the new command ([Agents that connect out](./reference/relay.md)). For a server added over SSH, use *Add server* again. Installing over an existing agent keeps its secrets and issues a new client certificate ([Servers](./reference/servers.md#other-ways-to-add-a-server)).

## Uninstall the dashboard

```bash
cd /opt/keelson
docker compose down        # stops it; the data volume stays, so installing again finds everything
docker compose down -v     # also deletes the data volume: the database and the master key are gone
```

Download a backup and keep your recovery file before `down -v`. Servers you connected keep running their services, but nothing manages them any more. Uninstall their agents with `sudo keelson-agent uninstall` (see [Servers](./reference/servers.md#removing-the-agent)). Remove `/opt/keelson` afterwards if you want the files gone too.

## Reaching the agents

The recommended way is the other direction. *Servers → Add server → Connect with one command* installs an agent that connects out to the dashboard (`curl -fsSL https://<dashboard>/install | sudo sh -s -- --code …`), so the server opens no port and holds no certificate. The dashboard must then be reachable from the servers over HTTPS. Set `KEELSON_PUBLIC_URL`, and make sure a proxy in front does not buffer or time out the streamed response on `/api/relay/connect` (the Caddyfile the installer writes sets `flush_interval -1` for that). The paths below are for an agent the dashboard reaches at a URL. Pick one per server:

| Path | How | Notes |
|---|---|---|
| **Private network** | WireGuard or Tailscale between the dashboard host and the server. The agent listens on the private address. | Nothing about the agent is public. Use `--allow-insecure-http` on the agent only if the link itself is encrypted. |
| **Public with mutual TLS** | The agent listens on a public address (`keelson-agent install --host … [--listen 0.0.0.0:7443]`, which sets up `--tls-cert`, `--tls-key` and `--tls-client-ca`). The dashboard presents a client certificate (the server's *Settings* tab: CA certificate, client certificate and key). | TLS 1.3 only. Without the client certificate the connection is refused before any request. |

On every path, the API token (read access) and the deploy secret (signed changes) still apply. An agent started without a deploy secret is read-only for the dashboard (*Read-only server*).

**Pairing with a one-time code (mutual TLS).** Run `sudo keelson-agent enroll-code` on the server and paste the line it prints into *Add server → Advanced → Enrol with a code*. No SSH access is needed, only a route from the dashboard to the agent's port. The dashboard pins the agent's certificate by the SHA-256 fingerprint in the line (TLS 1.3, no redirects, a timeout), sends the one-time code only after the fingerprint matches, then stores the token, deploy secret, CA certificate and a fresh client certificate. The line is never stored or logged. Details: [Servers](./reference/servers.md#enrolling-the-dashboard-with-a-one-time-code).

**Over SSH.** *Add server → Advanced → Install over SSH* installs the agent for you. The login you type is used for that one request and never stored.

## A computer that connects out (build machine)

The paths above all need the dashboard to reach the agent. A laptop behind a router cannot be reached, so it connects the other way: *Servers → Add server → Advanced → A computer that connects* makes a code (single use, 30 minutes) and shows the command to run on that computer. It needs Docker running (on a Mac, Docker Desktop open) and a route to the dashboard's address over HTTPS. Behind a proxy, set `KEELSON_PUBLIC_URL` so the command carries the right address, and make sure the proxy does not buffer or time out the streamed response on `/api/relay/connect` (the agent reconnects by itself when it does).

What such a machine can and cannot do (it builds, it never serves), its files and its security are in [Agents that connect out](./reference/relay.md#a-computer-that-connects-out-keelson-agent-connect). Offline is normal for a laptop: the dashboard lists it as offline with its last seen time and does not count it as an incident.

## GitHub

Two ways in, both optional: a **GitHub App**, which Keelson creates for you, and a **webhook** you add to a repository by hand. Both end at the same endpoint, `POST /api/webhooks/github`, and both are set up on the page at `/settings/integrations` (the GitHub and Cloudflare connections of the dashboard's scope are also listed in *Settings → Connections*). Nothing about which repository deploys what is configured on the dashboard: the project's file says it (`source.repo`, and the `on:` triggers of its services), and the delivery is matched to what the servers declare.

### Connect GitHub (the App)

A **public** repository needs none of this: *New project > From a repository* reads it as it is, and the project is deployed from its service page ([Builds](./reference/builds.md#a-public-repository-with-no-github-connection)). Connect GitHub for private repositories and for deployments on every push.

The App lets the dashboard read the repositories it is installed on, hear their pushes and pull requests, and the installation grants it commit statuses. The server's agent downloads the source with a short-lived token the dashboard hands it, and builds it with Docker ([Builds](./reference/builds.md)). The dashboard uses GitHub's [App manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest), so you create nothing by hand.

1. On `/settings/integrations`, click **Connect GitHub**. Choose a name (a short random suffix is proposed, because App names are unique across GitHub) and whether the App belongs to your account or to an organization. The button is off, with the reason, unless `KEELSON_PUBLIC_URL` is an **https** address, because GitHub calls the dashboard back on it and the App's webhook uses it. (`http://localhost` is accepted only with `KEELSON_INSECURE_COOKIES=true`, for development.)
2. The dashboard creates a **single-use state** (stored only as a hash, bound to your session, valid for 10 minutes) and posts the manifest to GitHub. GitHub shows one *Create GitHub App* button, the only approval.
3. GitHub redirects to `/api/github/app/callback`. The dashboard requires your session, checks and consumes the state (a missing, expired, reused or foreign state is refused and nothing is stored), exchanges the code with GitHub and stores the **App ID, the private key and the webhook secret** GitHub generated, encrypted and write-only.
4. You land on GitHub's install page for the App. Choose the account or organization and the repositories, and install. GitHub returns to the page, which lists the repositories the App can reach, with a link to the App's settings on GitHub and *Disconnect*.

The manifest asks for a **private** App (installable only by its owner) with these permissions and events, the webhook `<KEELSON_PUBLIC_URL>/api/webhooks/github`, the callback `<KEELSON_PUBLIC_URL>/api/github/app/callback` and the setup URL `<KEELSON_PUBLIC_URL>/settings/integrations?github=installed`:

| | |
|---|---|
| Repository permissions | **Contents: read**, **Commit statuses: read and write**, **Pull requests: read**, **Actions: read** (to list a branch's workflow runs), **Metadata: read** (always on). Nothing else. |
| Events | **Push**, **Workflow run** and **Pull request**. |

Connecting again while an App exists replaces it, and the old App's webhooks stop working at once (it stays on GitHub, so delete it there). *Disconnect* deletes the stored key. This dashboard uses github.com: GitHub Enterprise Server is not supported.

**When the dashboard moves to another address.** The App keeps the webhook address of the day it was created, so after a change of `KEELSON_PUBLIC_URL` (or *Settings, Address*) GitHub still calls the old one and pushes deploy nothing. The page compares the two, warns *Pushes do not reach this dashboard* and *Send them here* changes the address on GitHub; the webhook secret stays the same. Pushes made in the meantime are not replayed. An App calls one address only, so two dashboards cannot share one. The setup URL (where GitHub returns after an installation) cannot be changed by the dashboard: edit it in the App's settings on GitHub.

**The session cookie and links from elsewhere.** The session cookie is `SameSite=Strict`, so a page opened from another site (a link in an alert, a commit check, the redirect back from github.com) arrives without it. The dashboard bounces once through a small page of its own to get it back, for the opening of a page only: a form, a frame, an image or an API call of another site never gets the cookie. Whoever is really signed out signs in and lands on the page of the link. For GitHub's return, that is why `/api/github/app/callback` is let through the proxy's session redirect and checks the session itself.

**Without the App.** The same page, folded under *Advanced / manual setup*, takes a **personal access token** (fine-grained, read-only on Contents, Actions and Metadata) so the dashboard can read repositories when no App is set up, and lets you enter an App you created yourself (App ID and private key). The token is checked against GitHub before it is saved and only used from the dashboard's server.

### The webhook

GitHub cannot sign in and cannot reach the agents, so GitHub talks to the dashboard and the dashboard talks to the agents as usual. `POST /api/webhooks/github` is the one dashboard endpoint reachable without a session. It answers 503 until a webhook secret exists (the App's, or one generated on the page).

GitHub has to reach the dashboard from the internet. `KEELSON_ALLOWED_IPS` stays in force for this path (it is checked before anything else), so if you use it, also allow GitHub's webhook ranges: `curl -s https://api.github.com/meta`, key `hooks`. Behind a reverse proxy, pass this path through like the rest, and keep `KEELSON_TRUST_PROXY=true` for the allowlist.

The App needs no repository webhook. To use a repository webhook instead (or besides), go to the repository, *Settings → Webhooks → Add webhook*; the page shows the values to copy in its *Advanced / manual setup* section:

| Field | Value |
|---|---|
| Payload URL | `https://<your dashboard>/api/webhooks/github` |
| Content type | `application/json` |
| Secret | the one generated on the page (shown once; regenerating replaces it, removing deletes it) |
| Events | *Let me select individual events*: **Pushes**, **Workflow runs** and **Pull requests** |

### What a delivery does

The signature (`X-Hub-Signature-256`, HMAC-SHA256 of the raw body) is checked in constant time against the webhook secrets **before** the body is parsed, and a wrong one is a bare 401. Bodies above 1 MiB are refused (413). A `ping` is answered. The delivery is then matched to every enabled project of every server whose `source.repo` is that repository, and to its services by their triggers:

| Event | Deploys |
|---|---|
| A push to a branch | The services whose `on.push` matches the branch (the trigger's own `branches`, else the project's `source.branch`) and, when it lists `paths`, a changed file. A push whose changed files are unknown deploys. |
| A push of a tag | The services whose `on.tag` glob matches the tag. |
| A finished workflow run | The services whose `on.workflow` names the workflow (its display name or file name), when the run **succeeded**, is on the project's source branch, was not started by a pull request and does not come from a fork. |
| A pull request opened, reopened or updated | The preview environment `pr-<n>`, created or renewed from the project's one `pull_request` template, with every service at the head commit, when the pull request merges into the source branch and comes from the repository itself (never a fork). |
| A pull request closed | The removal of its preview. |

Everything else is acknowledged and ignored, and the answer says why a matched service was skipped. A delivery goes through the same operations as the *Deploy* button, with the actor `github-webhook` and the `deploy` scope, and each action is claimed before it runs, so a redelivery or two simultaneous deliveries deploy once. A non-2xx answer makes GitHub flag the delivery and offer a redelivery, which retries what failed and leaves what deployed.

**Commit statuses.** The App is created with *Commit statuses: read and write*, and the installation must grant it. The dashboard does not post a status on a commit today, and writes nothing else to GitHub either.

**Security notes.**

- **A build runs the repository's Dockerfile on the target server.** Anyone who can push to a branch a service deploys from, or open a pull request from a branch of the same repository when the project has a preview template, can run code on that server, within the agent's build limits (memory, CPU, no privileged mode, no Docker socket). Deploy production from a protected branch, and use a separate server for previews.
- Fork pull requests never build, and builds get **no secrets**: secret build arguments and BuildKit secrets are not supported.
- The secret is stored encrypted and write-only. The endpoint is public and has no rate limit of its own, so keep an allowlist or a firewall rule in front of it when you can.

## Cloudflare

*Settings → Integrations* has a **Cloudflare** card for a Cloudflare API token. Create a *Custom Token* on Cloudflare's [API tokens page](https://dash.cloudflare.com/profile/api-tokens) with **Zone → Zone → Read** and **Zone → DNS → Edit**, limit *Zone resources* to the zones you serve routes on, and paste it. Storing or replacing it asks for the password again. Before saving, the dashboard checks the token with Cloudflare and lists the zones it sees. The token is stored encrypted and write-only, only used from the dashboard's server, and recorded in the audit log. *Disconnect* asks for the password and deletes it.

The dashboard does not create DNS records from a page: point each route's host at the server yourself, and the proxy gets the certificate once it answers ([Serve services on a domain](./reference/proxy.md#serve-services-on-a-domain)).

## API tokens (REST API and MCP)

For scripts, CI jobs and AI assistants (through the [MCP server](./mcp.md)) that should read this dashboard, and optionally act on it. **Settings → API tokens** creates them. A token is the credential for the REST API under `/api/v1`, and nothing else accepts it.

**Creating one** asks for the password again, a name, a **scope**, the servers it may reach and an **expiry** (default 30 days, at most 365; a token cannot be extended, so make a new one). The token (`kst_` and 43 characters) is shown **once**, with a copy button and the `KEELSON_URL` / `KEELSON_TOKEN` block for an MCP client. Only its SHA-256 is stored, with the first 8 characters to recognise it in the list. **Revoking** takes effect on the very next call.

| Scope | A token of this scope may |
|---|---|
| `read` | Read everything the dashboard shows (servers, projects, services, deployments, logs, jobs, databases, previews, proxy), and nothing it changes. |
| `deploy` | Also deploy, roll back, promote, approve, cancel and retry deployments, start, stop and restart services, run jobs and backups, restore tests, key checks, previews and test notifications. It cannot edit configuration or secrets. |
| `config` | Also edit the files of the server and of projects (and restore a version), delete a project, adopt a container, write secrets, clone a database and rotate its password. |

- A token can be **limited to some servers**. The others answer `403` and do not appear in the lists. The dashboard-wide audit log (`/api/v1/audit`) needs a token that is not limited.
- A `read` or `deploy` token can be **limited to some projects** too, so that a CI job deploys its own project and sees nothing else on the server ([what it may call](./reference/api.md#the-dashboard-s-operator-api)).
- No response carries an agent token, a deploy secret, a certificate or a key. Nothing of the dashboard's own security (sessions, second factors, API tokens) is reachable with a token.
- Call it with `Authorization: Bearer kst_...`. Every response is JSON with `Cache-Control: no-store`; errors are `{"error": "..."}`. The routes are in [API](./reference/api.md#the-dashboards-operator-api).

Status codes: `401` for a missing, malformed, unknown, revoked or expired token (one body for every cause). `403` for a valid token that may not do this (scope, server). `429` with `Retry-After` for a client that failed 5 times in 15 minutes (the sign-in throttle, per client address; behind a reverse proxy set `KEELSON_TRUST_PROXY=true` or every client counts as one). `404` for an unknown server or object. `400` for a bad parameter or body. `502` when the agent does not answer. The agent's own refusals pass through with its message. `KEELSON_ALLOWED_IPS` applies to the API like to every page.

Writes use the same signed agent calls as the buttons, with the actor `token:<name>` in the agent's audit log and in the dashboard's. Each call a valid token was refused is recorded too (`api_denied`). A `401` is counted for the throttle but not logged. `last used` and its address are written at most once a minute per token.

## Hardening checklist

- Sign-in needs the password, then a second factor: an authenticator code, or a passkey (which replaces both). Set `KEELSON_REQUIRE_2FA=true` once enrolled.
- Sessions are server-side: each can be listed and revoked from **Settings, Security**, goes idle after 7 days and ends after 30. Changing how the account is protected asks for the password again.
- Failed sign-ins and second-factor attempts share one throttle (5 per 15 minutes per client) that survives restarts. Sign-ins, failures, security changes and revocations are in the dashboard's audit log, which [Activity](./dashboard.md#activity) lists as security events.
- API tokens (see above) are scoped, expire (30 days by default, 365 at most), can be limited to some servers and projects, are stored as a hash and are shown once. Prefer `read`, and a `deploy` token limited to the servers it needs.
- Responses carry a nonce-based content security policy, `X-Frame-Options: DENY`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, and HSTS over https.
- Restrict who can reach it with `KEELSON_ALLOWED_IPS`, or put it behind a VPN, when you can.
- **Unlocking changes (off by default).** With `KEELSON_STEP_UP=on` (in `dashboard.env`, then `docker compose up -d`), a signed-in session can look at everything but changes nothing sensitive until it is **unlocked**: the padlock in the top bar appears, and asks for the password, then the second factor or a recovery code; ten minutes, for that session only. Without it, which is the default, a signed-in session can make those changes directly and there is no padlock. Turn it on when a stolen session would be a real risk (a shared computer, a session you leave signed in on a device you do not fully control): a stolen cookie then cannot rewrite configuration or plant its own passkey. What asks for it: an edit of a project's or the server's file that changes what runs, where traffic goes or where data and alerts are sent; secrets; connections; servers; downloading a copy of the dashboard; updating the dashboard. Deploying, rolling back, promoting and approving never do.
- `GET /api/health` answers 503 with a coarse reason when the database or the master key cannot be used (it caches the answer for 5 seconds), so a monitor sees a broken dashboard. A server whose stored credential can no longer be decrypted (a wrong `KEELSON_DASHBOARD_KEY`) is shown as unreadable on its own card instead of breaking the whole fleet page.
- The browser never talks to an agent. The dashboard's server does, and holds the credentials.
