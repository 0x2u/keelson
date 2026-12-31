# Hosting the dashboard

Install it, back it up, update it, protect it. The dashboard can deploy to all your servers, so protect it well.

Every setting and what happens behind each button is in [Dashboard settings](./reference/dashboard.md).

## Run it

```bash
curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh -s -- --domain keelson.example.com
```

You need Docker with the compose plugin, 2.24 or newer. The files go in `/opt/keelson`.

| Option | Result |
|---|---|
| none | HTTPS at a free name made from your public IP, such as `203-0-113-5.sslip.io`. Ports 80 and 443 must be open. |
| `--domain <name>` | HTTPS at your own name. Its DNS record must already point to this machine. |
| `--private` | Only on this machine, at `127.0.0.1:3000`. |
| `--version vX.Y.Z` | A precise version. |
| `--dir <path>` | Another folder than `/opt/keelson`. |

Without a public address, or when ports 80, 443 or 2019 are taken, the installer chooses `--private` by itself.

You can run the command again at any time: it updates the install and keeps your settings.

**Change the address later:** *Settings, Address*. It shows the DNS record to create, checks it, and goes back to the old address if the new one does not answer.

**With your own reverse proxy or without the installer:** see [Run the image yourself](./reference/dashboard.md#run-the-image-yourself).

### First sign-in

1. Open the link the installer prints. It holds a setup token, valid for 24 hours. Restarting the dashboard makes a new one, shown in its log.
2. Choose a password of 12 characters or more.
3. Download the recovery file. It holds the **master key**, which encrypts everything the dashboard stores. Keep it away from this machine.
4. Set up a second factor in *Settings, Security*, and keep the recovery codes.

## Use this machine as a server

Press **Use this machine** on the first page, or in *Servers, Add server*. It installs the agent here and connects it. Docker must be installed.

This gives the dashboard control of the machine it runs on. That is why it asks for your password when [unlocking](#unlock-before-sensitive-changes) is on.

It refuses when an agent is already installed. No button? Run the install command again as root: it adds the helper it needs. [How it works](./reference/dashboard.md#use-this-machine).

## Reaching the agents

| Way | When | The server must |
|---|---|---|
| **The agent calls the dashboard** | By default | reach the dashboard over HTTPS. No open port. |
| **Private network** (WireGuard, Tailscale) | You already have one | listen on its private address. |
| **Public, with certificates on both sides** | The dashboard cannot be reached | open one port, 7443 by default. |

For the first one, use *Servers, Add server, Connect with one command*. For the others, see [Servers](./reference/servers.md).

If a proxy sits in front of the dashboard, it must not buffer or cut `/api/relay/connect`.

**A laptop that builds.** A computer behind a router can build images for your servers: *Add server, Advanced, A computer that connects*. It never hosts a site, and being offline is normal for it. [Details](./reference/relay.md#a-computer-that-connects-out-keelson-agent-connect).

## GitHub

You need it for private repositories and for push to deploy. A public repository works without it.

### Connect GitHub (the App)

The dashboard must have an https address, because GitHub calls it.

1. In *Settings, Integrations*, press **Connect GitHub**.
2. Choose a name, and your account or an organization.
3. On GitHub, press *Create GitHub App*, then choose the repositories.

That's all: there is no key to copy. The App can read your code and pull requests, and nothing else is written to GitHub.

Which push deploys what is in each project's file: see [triggers](./reference/configuration.md#triggers).

- **Moved the dashboard?** GitHub still calls the old address. *Settings, Integrations* warns you, and **Send them here** fixes it. Pushes made in between are not replayed.
- **Two dashboards?** Each needs its own App.
- **No App?** You can use a [webhook and a token](./reference/dashboard.md#a-webhook-by-hand) instead.

### Before you connect a repository

**A build runs the code of the repository on your server.** Anyone who can push to the branch can run code there, within the build limits.

- Deploy production from a protected branch.
- Build previews on another server than production.
- Pull requests from forks are never built.

If you use `KEELSON_ALLOWED_IPS`, also allow GitHub's addresses: `curl -s https://api.github.com/meta`, key `hooks`.

## Cloudflare

*Settings, Integrations* can store a Cloudflare API token, to check your zones. Give it *Zone: Read* and *DNS: Edit*, limited to the zones you use.

The dashboard does not create DNS records for your routes. Point each domain to its server yourself.

## What to back up

Two things, kept in two places:

1. **The master key**, in the recovery file you downloaded.
2. **The dashboard's data**: your list of servers, accounts, second factors and history.

Your projects, databases and sites are not in it. They stay on the servers and have [their own backups](./reference/databases.md).

**Automatic copies** (recommended). In *Settings, Backup*, choose a server, how often and how many to keep. That server encrypts each copy with its backup key and stores it with its own backups. Choose a server whose backups go to an S3 bucket, not to its own disk.

**By hand.** *Settings, Backup* downloads a copy. The dashboard reminds you after 30 days without one.

## Upgrading

Update the dashboard first, then the agents. Your services keep running.

1. In *Settings, About*, press **Update to vX.Y.Z**.
2. In *Servers*, press **Update N servers**.

**No button?** Run the install command of the version you want:

```bash
curl -fsSL https://github.com/0x2u/keelson/releases/download/vX.Y.Z/install.sh | sudo sh -s -- --version vX.Y.Z
```

It keeps your data, your settings and your domain. It also adds the button for next time.

Before each update, a copy of the data goes to `/opt/keelson/backups`. The last three are kept. After it, the images of older versions are removed, except the previous one.

An agent installed before v0.7.0 needs one last update by command. The page shows it. [Updating an agent](./reference/servers.md#updating-an-agent).

**There is no downgrade.** To go back, [restore the copy](#restore-the-dashboard) made before the update, then install the older version.

### One-click update

It needs a machine with systemd, an install made by `install.sh`, and a fixed version. If the dashboard runs `latest`, run the command above once.

If the new version does not start, the old one comes back by itself with its data, and *Settings* says why. The full log is in `/opt/keelson/update.log`.

A pre-release, such as `v1.0.0-rc.1`, is never offered. Install it with the command.

The dashboard asks GitHub once a day whether a new version exists. `KEELSON_UPDATE_CHECK=off` stops that, and removes the button.

## Lost password

For the **owner**, reset it from the machine:

1. On any computer with Node 24 and a copy of this repository, run `pnpm install`, then `pnpm run hash-password`, in `dashboard/`. Type the new password. It prints a line that starts with `KEELSON_ADMIN_PASSWORD_HASH=`.
2. Put that line in `/opt/keelson/dashboard.env`.
3. Run `cd /opt/keelson && docker compose up -d`.

Every session is closed. Your servers and settings are kept, and so is your second factor. If you lost it too, use a recovery code.

For **anyone else**, an admin makes a new link in *Settings, Accounts*.

## Restore the dashboard

You need the **copy** and the **master key** (in `keelson-recovery.txt`).

If a server kept the copy, decrypt it first with that server's backup key:

```bash
age -d -i key.txt dashboard-….db.gz.age | gunzip > keelson-dashboard.db
```

1. On a new machine, install the dashboard but do **not** open the setup page. Then stop it: `cd /opt/keelson && docker compose down`.
2. Next to the copy, run this with your key and the name of the file:

   ```bash
   KEY=...; FILE=keelson-dashboard-20261102-120000.db
   docker run --rm -e KEY -e FILE -v keelson_data:/data -v "$PWD":/in alpine sh -c '
     rm -f /data/dashboard.db-wal /data/dashboard.db-shm
     printf "%s\n" "$KEY" > /data/master.key && chmod 600 /data/master.key
     cp "/in/$FILE" /data/dashboard.db
     chown 1000:1000 /data/master.key /data/dashboard.db'
   ```

   If your key is in `KEELSON_DASHBOARD_KEY`, put it in `dashboard.env` and leave out the `master.key` line.
3. Start it: `docker compose up -d`. Open it with the new setup token from the log and choose a password.

All your servers and settings are back. With another `--dir`, `docker volume ls` shows the name of the volume.

## If you lose the master key

What the dashboard stored cannot be read any more, by anyone. **Your sites, databases and backups are not affected.** You start again with an empty dashboard:

1. Stop it and delete its data:

   ```bash
   cd /opt/keelson && docker compose down
   docker run --rm -v keelson_data:/data alpine sh -c 'rm -f /data/dashboard.db /data/dashboard.db-wal /data/dashboard.db-shm /data/master.key'
   ```
2. Run `docker compose up -d`, open it with the new token, choose a password and **download the new recovery file**.
3. On each server, run `sudo keelson-agent uninstall`. The services keep running. Then connect it again with *Add server*.
4. Connect GitHub and your other connections again.

## Uninstall the dashboard

```bash
cd /opt/keelson
docker compose down        # stops it and keeps the data
docker compose down -v     # also deletes the data and the master key
```

Your servers keep running their services. Remove their agents with `sudo keelson-agent uninstall` ([details](./reference/servers.md#removing-the-agent)).

## API tokens (REST API and MCP)

For scripts, CI and [AI assistants](./mcp.md). Create one in *Settings, API tokens*. It is shown **once**.

| Scope | It can |
|---|---|
| `read` | Read everything except secrets. |
| `deploy` | Also deploy, roll back, restart, run jobs and backups, create previews. |
| `config` | Also edit files, write secrets, delete a project and clone a database. |

- Limit it to the servers it needs. A `read` or `deploy` token can also be limited to some projects.
- It expires after 30 days by default, 365 at most.
- Revoking it takes effect at once.

Call the API with `Authorization: Bearer kst_...`. [Routes](./reference/api.md#the-dashboards-operator-api) and [answers](./reference/dashboard.md#answers-to-an-api-token).

## Hardening checklist

- [ ] Set up a second factor, then set `KEELSON_REQUIRE_2FA=true` to require one from everybody.
- [ ] Keep the recovery file and the recovery codes away from the machine.
- [ ] Turn on automatic copies in *Settings, Backup*.
- [ ] Limit who can reach the dashboard, with `KEELSON_ALLOWED_IPS` or a VPN.
- [ ] Give each API token the smallest scope, and only the servers it needs.
- [ ] Look at the open sessions in *Settings, Security* from time to time.
- [ ] Watch `GET /api/health`: it answers 503 when the dashboard cannot read its data.

### Unlock before sensitive changes

With `KEELSON_STEP_UP=on`, sensitive changes ask for your password and second factor again, then stay open for ten minutes. A padlock appears at the top.

This covers files, secrets, connections, servers, and downloads and updates of the dashboard. Deploying, rolling back and approving never ask.

Turn it on if you leave a session open on a computer you do not fully control.

To change any `KEELSON_…` setting, put it in `/opt/keelson/dashboard.env` and run `docker compose up -d` there. [All settings](./reference/dashboard.md#settings).
