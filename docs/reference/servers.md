# Servers

Add a server, update its agent, change its credentials, remove it.

A server needs Linux with **systemd**, a running **Docker** and root access, on amd64 or arm64.

## Add a server

In the dashboard, open *Servers, Add server* and press **Make the command**. Run it on the server:

```bash
curl -fsSL https://<dashboard>/install | sudo sh -s -- --code <one-time code> --name <name>
```

The agent installs, calls the dashboard, and the server appears. It opens **no port**. The code works once, for 30 minutes. [What the command does](./relay.md#connecting-a-server-with-one-command).

This is the right way unless the server cannot reach the dashboard.

## Other ways to add a server

They are under *Advanced*. In all of them the dashboard calls the agent, on port 7443 by default, with certificates on both sides.

| Way | When | What you do |
|---|---|---|
| **Install over SSH** | The dashboard can reach the server over SSH | Give the address and the login. Confirm the fingerprint of the server. The login is used once and never stored. |
| **Enrol with a code** | You don't want to give an SSH login | Install the agent yourself, then [paste a code](#enrolling-the-dashboard-with-a-one-time-code). |
| **A computer that connects** | A laptop that only builds | See [this page](./relay.md#a-computer-that-connects-out-keelson-agent-connect). |
| **Run it yourself** | No SSH from the dashboard | Run the [install command](#direct-connection-installing-the-agent) and paste its result. |
| **Existing agent** | An agent already runs | Give its address and token. Without its deploy secret, the server is read-only. |
| **Import a file** | Several servers at once | A JSON file, below. |

```json
{ "servers": [
    { "name": "local", "url": "http://127.0.0.1:7070", "token": "…" },
    { "name": "vps", "ssh": { "host": "203.0.113.7", "port": 22, "user": "debian" } } ] }
```

- With `url`: an agent that runs. It can also have `deploy_secret`, `ca_cert`, `client_cert` and `client_key`.
- With `ssh`: a server with no agent yet. It gets an *Install* button.
- A name that already exists is never replaced. The file holds tokens: keep it out of Git.

## Direct connection: installing the agent

On the server:

```bash
sudo ./keelson-agent install --host 203.0.113.10 > bundle.json
```

| Option | Meaning |
|---|---|
| `--host A,B` | Required. The names or addresses the dashboard uses to reach it. |
| `--listen ADDR` | Where the agent listens. `0.0.0.0:7443` by default. |
| `--name NAME` | Its name in the dashboard. The host name by default. |
| `--allow-from IP` | Opens the port in ufw for that address only. `auto` takes the address of your SSH session (with `sudo -E`). |
| `--no-enrolment-code` | Do not print a one-time code at the end. |
| `--upgrade` | Replace the agent and keep how it was set up. Use this for an update by hand. |

`bundle.json` holds the address, the secrets and the certificates. Paste it into *Run it yourself*, then **delete the file**.

### What it installs

| What | Where |
|---|---|
| The program | `/usr/local/bin/keelson-agent` |
| The service | `keelson-agent.service`, restarted if it stops |
| The account | `keelson`, with no login, in the `docker` group. **That group amounts to root on the server.** |
| The files you edit | `/etc/keelson/config` |
| The secrets and certificates | `/etc/keelson/token`, `/etc/keelson/deploy-secret`, `/etc/keelson/tls` |
| The data | `/var/lib/keelson` |

- Each server has its own certificate authority, valid for 10 years. Its key is readable by root only, so the agent does not hold it.
- Docker and Caddy are not installed for you. The dashboard can [start Caddy](./proxy.md#enable-the-proxy).
- If a new version does not answer, the old one comes back by itself.
- A server that calls the dashboard cannot also be installed this way. Uninstall it first.

### Enrolling the dashboard with a one-time code

On the server:

```bash
sudo keelson-agent enroll-code [--ttl 15m] [--url https://203.0.113.10:7443]
```

Paste the line it prints (`kse1.…`) in *Add server, Advanced, Enrol with a code*.

- The code works **once**, for 15 minutes (24 hours at most).
- The line also holds the fingerprint of the agent's certificate. The dashboard checks it before it sends the code.
- A wrong, used or expired code gets the same answer (`403`).
- After 5 failures in a minute the agent refuses every code for a while (`429`).
- Every use is in the agent's audit log.

To turn it off, start the agent with `--enroll-dir ""`. It needs certificates on both sides.

#### Where the client certificate comes from

`enroll-code` runs as root: it makes and signs the certificate at that moment, and leaves it in `/etc/keelson/enroll`. The agent hands it over once, then deletes it.

So until the code is used or expires, that key is on the disk, readable by root and the agent's account. Keep `--ttl` short.

Without a client certificate, the agent answers one request only: `POST /v2/enroll`.

## Updating an agent

Press **Update to vX.Y.Z** on the server, or **Update N servers** on *Servers*. Your services and the proxy are not touched.

- If the new version does not start, the old one comes back by itself.
- A server that is deploying, building or backing up is skipped. Wait, or choose *Update anyway* on its page.
- Servers are updated one after the other. A failure stops the rest.
- There is no downgrade. An agent newer than the dashboard means: update the dashboard first.

**Agent older than v0.7.0?** It needs one last update by hand, and the page shows how: a command to run, or the SSH login. After that, it is one click.

### What happens

1. The dashboard sends the new program to the agent, signed, with its SHA-256.
2. The agent checks it: right hash, newer version, right processor.
3. A systemd unit that runs as root (`keelson-agent-update`) installs it. The agent cannot replace itself.
4. The agent restarts, and the dashboard waits until it answers.

The log is on the server, in `/var/lib/keelson/update/update.log`.

| Request | Auth | What it does |
|---|---|---|
| `GET /v2/server/update` | read | The state: `idle`, `running`, `done`, `failed` or `rolled_back`. `available` says whether one click works. |
| `PUT /v2/server/update?version=vX.Y.Z&sha256=<hex>` | signed | The body is the program. `409` if an update is already running, `400` if the file does not fit. |

## Restarting a server

The updates of the system often need a restart. Plan it for the night, on the *System* page of the server: **Plan a restart**.

At the time you chose, the agent:

1. waits for the deployments, builds, jobs and backups under way, for an hour at most;
2. backs up every database that has [backups](./databases.md);
3. restarts the machine;
4. checks that every service that ran before runs again, for ten minutes at most.

You get a [notification](./notifications.md#events) at the end: `server.restarted`, or `server.restart_failed` with what is missing.

- **Everything on the server stops for a minute or two.** Nothing moves to another server meanwhile.
- If a backup fails or work does not end, the server is **not** restarted, and you are told.
- If the agent was off at that time, the restart is given up. It never happens late, in the middle of the day.
- You can change it or cancel it until the machine goes down.
- The agent keeps the plan: the dashboard can be off, or on that same server.
- A container that runs outside Keelson comes back only if Docker was told to restart it.

In the dashboard, only an admin who is signed in can plan it: an API token cannot. Whoever holds the server's deploy secret can too. The agent is not root and cannot restart a machine. It leaves a dated request, and a systemd unit (`keelson-agent-restart`) that can do only that obeys it. If the page asks for a command first, run it once on the server: `sudo keelson-agent install --upgrade`.

| Request | Auth | What it does |
|---|---|---|
| `GET /v2/server/restart` | read | The state: `idle`, `scheduled`, `preparing`, `restarting`, `checking`, `done`, `failed` or `cancelled`. `available` says whether it can be asked. |
| `PUT /v2/server/restart` | signed | `{at, skip_backups}`, both optional. No `at`: now. 31 days ahead at most. Replaces the one planned. `409` if one is under way. |
| `DELETE /v2/server/restart` | signed | Cancels it. `409` once the machine goes down. |

## Rotating a server's credentials

After a leak, or from time to time: *Settings* of the server, **Rotate credentials**. It replaces its token, its deploy secret and its certificate, without a login on the server.

Nothing can lock you out: both sets work until the new one is proven. An interrupted rotation is finished or undone by itself.

**Then update what used the old values:**

| What | Where to find the new values |
|---|---|
| A CI job or the [GitHub Action](../github-action.md) | `/etc/keelson/token` and `/etc/keelson/deploy-secret` on the server |
| A client certificate used elsewhere | The result of `sudo keelson-agent install --upgrade` |
| Another dashboard | Add the server again |

| Request | Auth | What it does |
|---|---|---|
| `GET /v2/server/credentials` | read | What can be replaced, the last rotation and the one waiting. Never a secret. |
| `POST /v2/server/credentials/rotation` | signed | Proposes `{id, token, deploy_secret, relay_credential, client_public_key_pem}`. Accepted beside the old ones for 30 minutes. |
| `POST /v2/server/credentials/rotation/{id}/confirm` | signed | Keeps only the new ones. Must be signed with the new secret. |
| `DELETE /v2/server/credentials/rotation/{id}` | signed | Drops the one that waits. |

The private key of a new certificate never leaves the dashboard.

## Certificate renewal

The agent's certificate lasts 5 years, and is renewed by itself 90 days before its end. A daily timer does it (`keelson-agent-host.timer`).

The dashboard's certificate is replaced by a [rotation](#rotating-a-servers-credentials). *Settings* of the server shows both dates, and an alarm comes 60 days before the end.

The authority itself (10 years) is not renewed. Install the agent again before then.

## Image updates

Turn on **Look for updates** on the server's *Images* page, or set `platform.image_updates`. The agent asks the registries once a day whether the images that run have something newer.

The images of the managed PostgreSQL and MySQL are always looked at, and [updated with a button](./databases.md#updating-it).

**It only tells you.** To update a service by itself, see [Automatic image updates](./deployments.md#automatic-image-updates).

| It says | Meaning | To take it |
|---|---|---|
| **New build** | The same tag now points to another image | Deploy the same version again |
| **Newer version** | A later tag of the same form: `1.31-alpine` after `1.29-alpine` | Deploy that tag |
| **Next major version** | `2.0` after `1.31`. Listed, never notified. | Read its notes first |

- `latest`, a date or a commit is only watched for a new build. An image run by digest is not watched.
- You get one message for all updates ([`image.outdated`](./notifications.md#events)), and not again for the same image within a week.
- For private registries, it uses the logins in `registries` of the server's file.
- Only the list of tags is read, so it does not count as a pull on Docker Hub.

## Removing the agent

In the dashboard: *Settings* of the server, **Uninstall the agent**. Or on the server:

```bash
sudo keelson-agent uninstall --dry-run    # only says what it would do
sudo keelson-agent uninstall
```

**Your services keep running.** They are just not managed any more. Then remove the server from the dashboard.

| Command | Removes |
|---|---|
| `uninstall` | The program and its service. Settings, secrets and history stay for a later install. |
| `uninstall --purge` | Also its settings, secrets, history, account and firewall rule. |
| `uninstall --purge --purge-operator-files` | Also the files you added in `/etc/keelson`. |

**Careful: `--purge` also deletes** the local backups in `/var/lib/keelson/backups` and the passwords of the managed PostgreSQL. Without them, its data cannot be used. Copy them first.

Docker containers and volumes are never removed. If the agent cannot be stopped, nothing is removed.
