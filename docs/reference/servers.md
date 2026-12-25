# Installing and connecting servers

A server is a machine with Docker and an agent. The dashboard reaches the agent in one of two ways:

- **The agent connects out** (the default). One command on the server installs the agent and opens a single outbound HTTPS connection to the dashboard. There is no inbound port, certificate, firewall rule or SSH login typed into a web form. See [Agents that connect out](./relay.md).
- **The dashboard reaches the agent** (direct). The agent listens on a private or public address and the dashboard connects to it over mutual TLS. This page covers that case: installing the agent, pairing it with a one-time code, removing it, and the other ways to add such a server.

Both run the same agent. Projects, services, deployments, jobs, databases, environments, the proxy and configuration editing behave the same; only the transport differs. The dashboard's Servers pages are described in [Dashboard](../dashboard.md).

## Requirements

Linux with systemd, a running Docker engine, root, amd64 or arm64. `install` checks for systemd and for Docker before it changes anything, and it does not install Docker. It does not install Caddy either: a server that serves domains runs Caddy beside the agent and names its admin API in `platform.proxy` ([Proxy](./proxy.md)).

## Connecting a server (default)

*Servers → Add server* shows a command to run on the server:

```bash
curl -fsSL https://<dashboard>/install | sudo sh -s -- --code <one-time code> [--name NAME]
```

It ends in `keelson-agent install --dashboard <url> --code <code>`. Details, upgrade and uninstall are in [Agents that connect out](./relay.md#connecting-a-server-with-one-command).

## Direct connection: installing the agent

```bash
sudo ./keelson-agent install --host 203.0.113.10 [--name NAME] [--listen 0.0.0.0:7443] [--allow-from IP|auto] > bundle.json
sudo ./keelson-agent install --upgrade      # replace the installed agent with this binary, keeping how it was set up
sudo keelson-agent enroll-code [--ttl 15m]  # prints a one-time enrolment string for the dashboard's "Enrol with a code" (see below)
sudo keelson-agent uninstall [--purge [--purge-operator-files]] [--dry-run]   # prints what it did (or would do) as JSON; the services keep running
```

`scripts/build-agent.sh` builds static binaries for Linux and macOS, amd64 and arm64, with `SHA256SUMS`, in `dist/agent`. `install` needs root, Docker and systemd. Flags:

| Flag | Meaning |
|---|---|
| `--host A,B` | Names or addresses the dashboard reaches the server by: the subject names of the server certificate, and the host of the URL in the bundle. Required. |
| `--listen ADDR` | Where the agent listens. Default `0.0.0.0:7443`. |
| `--name NAME` | The server's label in the dashboard. Default: the host name. |
| `--allow-from IP\|auto` | With ufw active, opens the agent's port for that address only (`auto` takes the address of the SSH session, which `sudo` drops: use `sudo -E` or give the address). Without ufw it says so, and you open the port yourself. |
| `--no-enrolment-code` | Do not end with a one-time enrolment code. |
| `--upgrade` | Replace the agent with this binary, keeping the settings the installation remembers. |

What `install` does, and the only thing the dashboard asks a server to do over SSH:

| What | Detail |
|---|---|
| Account | A system user `keelson`, no login, member of the `docker` group. **Docker group membership is root-equivalent on the host**, so treat the agent as root. |
| Files | `/usr/local/bin/keelson-agent`; `/etc/keelson` (`root:keelson 0750`) with `token` and `deploy-secret` (mode `0640`, group `keelson`) and `install.json` (what `--upgrade` remembers); `/etc/keelson/config/server.yaml` and `/etc/keelson/config/projects.d/` (owned by `keelson`: the agent rewrites them when you edit configuration through the API; a starter `server.yaml` is written only when none exists); `/etc/keelson/tls`; `/etc/keelson/enroll` (pending one-time enrolment codes, `root:keelson 0770`); `/var/lib/keelson` (`0700`, the database and secrets). |
| Certificates | A certificate authority **per server** (ECDSA P-256, 10 years), a server certificate for the `--host` names (5 years, [renewed by the server itself](#certificate-renewal)) and a client certificate for the dashboard (5 years, replaced by a [rotation](#rotating-a-servers-credentials)). The CA key stays in `/etc/keelson/tls/ca.key`, readable by root only, so the agent, which faces the network, never holds it. The agent requires a client certificate signed by that CA (TLS 1.3). |
| Service | `keelson-agent.service` runs `keelson-agent run --listen ... --token-file --deploy-secret-file --config-dir /etc/keelson/config --data-dir /var/lib/keelson --tls-cert --tls-key --tls-client-ca --enroll-dir`. `Restart=always`, `TimeoutStopSec=180`, `NoNewPrivileges`, `PrivateTmp`, `ProtectSystem=full`, `ProtectHome=read-only`, writes allowed only to the config, enrolment-code and data directories. |

It prints the **connection bundle** as JSON on standard output (progress goes to standard error): `version`, `name`, `url`, `token`, `deploy_secret`, `ca_cert`, `client_cert`, `client_key`, `agent_version`, any `notes` (a closed firewall, say) and, on a fresh install, an `enrolment` string with `enrolment_expires`, which is also printed on standard error. The client key exists only in that output. Keep it as secret as the token, and delete the file once the dashboard has it.

Re-running `install` upgrades the agent: the binary and unit are replaced and the service restarted. If the new version does not answer health checks, the previous binary, unit, settings and database copy are put back. A re-run with fewer flags than the first time would quietly change the unit, so for an upgrade use **`sudo ./keelson-agent install --upgrade`**. It takes the listen address, host names and name the installation remembers, refuses a server where nothing is installed, keeps the configuration, secrets and certificate authority, and never makes an enrolment code. Running containers are not touched.

A server that already connects out refuses a direct install, and the other way round: uninstall first.

Limits: nothing renews the certificate authority, which lasts 10 years; before it ends, install the agent again from nothing. Only Linux with systemd is supported.

### Enrolling the dashboard with a one-time code

Instead of copying a token, a deploy secret, the CA certificate, a client certificate and a client key into the dashboard, run one command on the server:

```bash
sudo keelson-agent enroll-code [--ttl 15m] [--url https://203.0.113.10:7443]
```

It prints one line, the **enrolment string** (`kse1.` followed by base64url, no padding, of `{"u": <URL>, "fp": <SHA-256 of the agent's server certificate>, "c": <code>}`), and nothing else on standard output, so `keelson-agent enroll-code | pbcopy` works. When the code expires goes to standard error. Paste the string into the dashboard's *Add server → Enrol with a code*. The URL and the fingerprint default to what `install` recorded (`/etc/keelson/install.json`) and to `/etc/keelson/tls/server.crt`; `--url` overrides the address.

The code is 24 random bytes (192 bits), **works once** and lives 15 minutes by default (`--ttl`, at most 24 h). The dashboard first connects to the URL and compares the SHA-256 of the certificate the agent presents with `fp`, so it sends the code only to an agent whose certificate it was told to expect. It then calls `POST /v2/enroll` with `{"code": "..."}`. That call needs neither a client certificate nor the token and answers `200 {"ca_pem", "client_cert_pem", "client_key_pem", "token", "deploy_secret"}` with `Cache-Control: no-store`. Errors:

- `400 invalid`: malformed body.
- `403 forbidden` (`invalid or expired code`): the **same answer** for an unknown, a used and an expired code.
- `404 not_found`: enrolment is not enabled on this agent.
- `429` with `Retry-After`: after 5 failed attempts in a minute, counted **for the whole agent, not per address**, since the agent may sit behind a proxy that shows one address for everybody. The cost is that someone who can reach the port can keep enrolment locked by failing five times a minute, which blocks pairing and nothing else. While limited, even a right code is refused.

Every redeemed code, and every refused code that was once valid, is a line in the agent's audit log (by the short hash of the code, never the code).

**When it is on.** Enrolment is enabled when the agent runs with mutual TLS (`--tls-client-ca`) and `--enroll-dir` (`KEELSON_ENROLL_DIR`, default `/etc/keelson/enroll`) is not empty. `--enroll-dir ""` turns it off. The agent's log says which. An agent started without mutual TLS answers `POST /v2/enroll` with `404`.

**The TLS handshake.** With enrolment on, the listener asks for a client certificate but does not insist on one, because a dashboard that has not been paired yet has none. A certificate that is presented must still be signed by the agent's CA, otherwise the handshake fails. To keep mutual TLS as strict as it is without enrolment, a gate runs in front of everything else: whenever mutual TLS is configured, **every** request without a verified client certificate, whatever its path or method (unknown paths included), is answered `401 {"code": "unauthorized", "error": "client certificate required"}` before any handler runs, except `POST /v2/enroll`.

#### Where the client certificate comes from

The CA key is `root:root 0600` and the agent runs as the unprivileged `keelson` account, so the agent **cannot sign** certificates at run time, and enrolment does not change that. `enroll-code` runs as root. When it creates the code it signs the dashboard's client certificate (the same call `install` makes: CN `keelson-dashboard`, client authentication only, 5 years) and leaves the certificate and key in `/etc/keelson/enroll/<SHA-256 of the code>.json` (owner `root`, group `keelson`, mode `0640`). The agent only reads that file and deletes it: when the code is redeemed, when it is tried after its expiry, and in a sweep every minute (and at start). The directory is `root:keelson 0770` and writable in the unit's `ReadWritePaths`, because deleting a file needs write access to its directory.

The trade-off: for up to the code's lifetime, an unredeemed client key sits on disk, readable by root and the `keelson` account. That account already holds the token and the deploy secret and is root-equivalent through the Docker group. The alternative, where the agent signs when the code is redeemed, would need the CA key readable by the agent. Keep `--ttl` short. A redemption inserts the code's hash in the agent's database **before** anything is read or returned, and the primary key lets exactly one of any number of concurrent redemptions through, so a file that could not be deleted still cannot be redeemed twice.

## Rotating a server's credentials

A server and the dashboard know each other by a read token and a deploy secret, plus a client certificate for a directly reached server or a connection credential for one that connects out. *Rotate credentials* on the server's *Settings* tab replaces them all, without a login on the server.

It works in two steps, so that no crash, timeout or lost answer can lock either side out:

1. The dashboard makes the new values and stores them next to the old ones, then gives them to the agent in a request signed with the current deploy secret. The private key of the new client certificate never leaves the dashboard: the agent signs the public key. The agent accepts both sets.
2. The dashboard proves the new ones with a real call (a server that connects out reconnects with its new credential first) and confirms with a request signed by the new secret. The agent then refuses the old ones and ends the streams they had opened.

A rotation that is interrupted is finished or undone: the dashboard retries every few minutes (*Finish rotation* does it at once), and it only forgets the new values after proving that the old ones still work. A rotation the agent hears nothing more about expires after 30 minutes. Both sides write it to their audit logs.

What else used the old values needs the new ones: a CI job or the [GitHub Action](../github-action.md) that calls the server (the token and deploy secret are in `/etc/keelson/token` and `/etc/keelson/deploy-secret`, updated a few seconds after the rotation; a new client certificate comes with `sudo keelson-agent install --upgrade`, in the bundle it prints), and a second dashboard (add the server again). A client certificate of an earlier installation or enrolment is refused from then on; one made afterwards works. A copy of the dashboard's database taken before a rotation holds values that no longer work.

The files under `/etc/keelson` belong to root, and the agent does not run as root: `keelson-agent-host.path` runs `keelson-agent sync-host` when a rotation changes `<data-dir>/credentials.json`. The agent itself reads the new values from that file at once.

A server with an agent from before this cannot rotate: update it first.

| Request | Auth | What it does |
|---|---|---|
| `GET /v2/server/credentials` | read | `{client_certificate, relay_credential, rotation_id, rotated_at, pending}`: what a rotation can replace on this server, the last one confirmed, and the one waiting (`{id, expires_at, client_cert_pem}`). Never a secret. |
| `POST /v2/server/credentials/rotation` | signed | `{id, token, deploy_secret, relay_credential, client_public_key_pem}`: take these next to the current ones for 30 minutes. `id` is 16 to 64 hex characters; the secrets 32 to 256 characters of `A-Z a-z 0-9 _ -`, never used before; `relay_credential` only for a server that connects out, `client_public_key_pem` (ECDSA P-256) only with mutual TLS. |
| `POST /v2/server/credentials/rotation/{id}/confirm` | signed | The new values become the only ones. `409` unless the request is signed with the new deploy secret, presents the new client certificate, and the new connection credential was used, where there are any. |
| `DELETE /v2/server/credentials/rotation/{id}` | signed | Drop a rotation that waits. |

## Certificate renewal

`keelson-agent-host.timer` runs `keelson-agent sync-host` daily. When the server certificate ends within 90 days it is issued again by the server's authority, for the same names and key, and the running agent takes it up without a restart. It is on by default; `systemctl disable --now keelson-agent-host.timer` turns it off. It needs the CA key in `/etc/keelson/tls/ca.key`: with the key kept elsewhere, renew by hand. The dashboard shows the end of each certificate on the server's *Settings* tab and lists a server in *Needs attention* when one ends within 60 days. Servers installed before this get the units with their next agent update.

## Removing the agent

`sudo keelson-agent uninstall` (or *Server settings → Agent → Uninstall the agent* in the dashboard, over SSH like the install) removes the agent **without touching what it ran**:

- The services' containers are never stopped or removed. They keep serving with their restart policy and are just no longer managed. The report lists them.
- The agent is stopped first. If it cannot be stopped (or is still active after the stop), **nothing is removed**, because a unit that restarts a deleted program in a loop is worse than the agent.
- Removed in every case: the unit, the binary, and `relay.json` (the credential a connected server holds, which a dashboard that forgot the server refuses).
- Without `--purge` the configuration, secrets, certificates, history and account stay (`/etc/keelson`, `/var/lib/keelson`), so a later install picks up where this one stopped. With `--purge` they go too, with the firewall rule the install added and the account.
- `--purge` destroys some things you may care about. The report and `--dry-run` list them (names, counts and sizes only, never contents): the managed PostgreSQL's superuser password file and every role password file under `/var/lib/keelson/postgres`, and the local backups under `/var/lib/keelson/backups`. Without those password files the managed PostgreSQL data cannot be used or recovered. The backups are deleted with the data directory, so copy them away first. Nothing is removed from Docker (the PostgreSQL container and its volume stay).
- `--purge` **keeps operator-added files in `/etc/keelson`**: anything the installer did not write, such as project files under `config/projects.d`, `db-*` password files, a bot token or any secret a project file names. The installer's own files (`server.yaml`, token, deploy secret, certificate authority and server certificate, `install.json`, `relay.json`, enrolment codes) are deleted. The others stay (handed to root, since the account is removed) and the report lists each under "kept: pass --purge-operator-files to delete". Add `--purge-operator-files` to delete them too. The flag is an error without `--purge`.
- A ufw rule is removed only if it still carries the comment the installer gave it (`keelson-agent`), and only for the address the install recorded. A rule you wrote yourself is never deleted.
- After the agent has stopped, a failing step does not prevent the others. Every problem is listed in the report (`problems`) and the exit status is non-zero. Running it again, or on a server without the agent, is harmless.
- `--dry-run` changes nothing and prints what would be removed and what would stay.

In the dashboard, the wizard logs in once (host key confirmed first, the login never stored), shows what would be removed and what would stay for both choices, warns when the agent is deploying or running a job, and asks you to type the server's name. Forgetting the server in the dashboard is the last step, after you have read the result.

## Other ways to add a server

*Servers → Add server* leads with *Connect with one command*. The advanced ways are for reaching an agent from the dashboard (SSH, a code, an address) when the server may open a port and the dashboard may hold its certificate. *A computer that connects* is a build machine ([relay](./relay.md#a-computer-that-connects-out-keelson-agent-connect)).

1. **Install over SSH.** You give the address, the SSH port, a user and a key (or a password). The dashboard first reads the server's SSH host key **without logging in** and asks you to confirm its fingerprint, so no credential is sent to a server you have not recognised. Then it logs in, uploads its own agent binary (checked by SHA-256 on the server), runs `install --host ADDRESS --name NAME --listen ADDR [--allow-from IP]`, checks the agent over mutual TLS and saves the server. **The SSH login is used for that one request and never stored.** Running it again on the same server is safe.
2. **Enrol with a code**, for servers you can reach but do not want to give SSH access to, without copying five secrets: run `sudo keelson-agent enroll-code` on the server and paste the line (`kse1.…`) in the dashboard. A link `…/servers/new?enrol=kse1.…` opens the form with the field filled in and never submits by itself.
3. **Run it yourself**: download the binary, copy it over, run `sudo ./keelson-agent install --host ADDRESS > bundle.json`, open the port, paste the bundle.
4. **Existing agent**: its URL and token. Optional inputs are the deploy secret (without it the server is read-only in the dashboard, with no deploy and no rollback), a CA certificate, and a client certificate and key for mutual TLS.
5. **Import a file**, to register several servers at once; see `dashboard/servers.example.json`:

   ```json
   { "servers": [
       { "name": "local", "url": "http://127.0.0.1:7070", "token": "…" },
       { "name": "vps", "ssh": { "host": "203.0.113.7", "port": 22, "user": "debian" } } ] }
   ```

   An entry with a `url` is an agent that already runs (optional `deploy_secret`, `ca_cert`, `client_cert`, `client_key`). An entry with an `ssh` section is a server with no agent yet: the result lists it with an *Install* button that opens the installer with the fields filled in, since a file cannot hold the confirmation of a host key or an SSH login. A name that already exists is never overwritten. The file holds tokens: `*.local.json` is git-ignored.

Whichever way you use, the same agent is installed and the dashboard receives the same bundle (see [Direct connection](#direct-connection-installing-the-agent)).

## Image updates

With `platform.image_updates` in the server's file, or *Look for updates* on the server's *Images* tab, the agent asks the registry of every image that runs, managed by Keelson or not, whether it has something newer. It asks when it first sees the image, then once a day. This only tells: nothing is pulled and no service changes. A service that should take its updates by itself says so in its own file ([`on.image_update`](./deployments.md#automatic-image-updates)); its image is then asked about even when this is off.

- **New build.** The tag names another image than the one that runs. Deploy the same version again to take it.
- **Newer version.** A later tag of the same form and the same major version exists: `1.31-alpine` follows `1.29-alpine`; `1.31`, `1.31-alpine-slim` and `1.31-alpine-rc1` do not. A later build of the same version (`1.29-r2` after `1.29-r1`) is not told: build counters start again, and the higher one may be the older image. Deploy the newer tag to take it.
- **Next major version.** A tag of the same form with a later first number. It is listed, never notified: it may need more than a deployment (a new major version of PostgreSQL does not read the data of the old one).

A tag that is no version (`latest`, `alpine`, a date, a commit) is only watched for a new build. An image run by digest is not watched. An image its registry does not show is counted apart: it was built on the server, or its registry asks for a login the server does not have. The logins are those of `registries` in the server's file, sent only over https.

The event `image.outdated` tells of the updates found, all in one message ([Notifications](./notifications.md#events)). An image already told of is told of again only for another update, and at least a week later. Without a channel to tell, it is kept and told once there is one.

For each service run from an image of a registry, the list says what it does with the update: how far its policy goes and what comes next (with the time when a window or an age holds it back), or why nothing does (it failed, somebody went back from it, it is further than the policy goes, the service is stopped). A service without a policy can be given one there; the window and the minimum age are in the service's settings.

The agent asks the registries itself, over https: a mirror or an insecure registry set in the Docker engine is not used. It reads the digest of a tag and the list of tags, which Docker Hub does not count as pulls.

## Updating an agent

The dashboard carries one agent binary per platform (`linux/amd64`, `linux/arm64`) and knows the version of each: its own, and the one each server reports (`GET /v2/info`). When a server runs an older agent, its header and the *Servers* list show *Update available*, and its **Update** page offers the update.

### One click

**Update to vX.Y.Z** on the server's *Update* page (and **Update N servers** on *Servers*) sends the carried binary to the agent and follows the update until the new version answers. It works the same for a server the dashboard reaches and for one that connects out, since the binary travels the connection the dashboard already has (for a server that connects out, as a [streamed request body](./relay.md#a-request-body-over-the-relay)).

1. The dashboard checks that the agent can update itself, that the update goes forward (a downgrade is refused), and that nothing is running that a restart would cut short. A deployment, a build or a backup under way shows as busy: wait, or choose *Update anyway* on that server's page. It asks for the unlock like other dangerous actions when step-up is on, and is recorded in the audit log as `agent_update_requested`.
2. It streams the binary with `PUT /v2/server/update?version=vX.Y.Z&sha256=<hex>` (signed with the deploy secret; the body is the raw binary). The agent writes it to `<data-dir>/update/agent.new` and refuses it unless the sha256 matches, the version is a plain `vMAJOR.MINOR.PATCH` newer than the one that runs, and the file is an ELF for this machine's architecture. It then writes `<data-dir>/update/request.json`.
3. A systemd path unit installed by `keelson-agent install` (`keelson-agent-update.path`) sees the request and starts `keelson-agent-update.service`, which runs as root: `keelson-agent apply-update`. The unprivileged agent never replaces its own binary, and nothing is run from the folder the agent can write to. The updater deletes the request first (a failing update does not repeat), copies the binary to a root-owned file next to `/usr/local/bin`, checks its sha256 and that `version` prints the requested release, then runs that binary's `install --upgrade`: the same code, health check and automatic return as the [manual upgrade](#direct-connection-installing-the-agent). It works for a server that connects out too (`install --upgrade` detects `relay.json`).
4. The agent restarts, so it does not answer for a short while: the dashboard shows *Restarting…* and keeps asking. The status is written by the updater to `<data-dir>/update/status.json` and read with `GET /v2/server/update`; it survives the restart. The progress shows *Checking*, *Installing*, *Starting*, then *Updated to vX.Y.Z*.

Running containers and the proxy are not touched. The configuration, secrets and certificates are kept.

**If the new version does not come up**, `install --upgrade` puts back the previous binary, units, settings and database copy, and the update ends as `rolled_back`: the page says *The new version did not start, so vX runs again*. If even that fails the state is `failed`, with a sentence saying what to do. The updater's full output is in `<data-dir>/update/update.log` on the server (`/var/lib/keelson/update/update.log` by default; `root:keelson`, `0640`). The dashboard stops waiting after 15 minutes without an answer that settles the run, and says so.

**Update all.** On *Servers*, a bar appears when at least one server offers one click and is behind: **Update N servers**. The servers are updated one after the other, never in parallel. A server that is busy is skipped, with what keeps it busy. A server that fails, rolls back or stalls stops the run, so the others still serve and nothing else is touched. A server that cannot update itself is listed with a link to its *Update* page.

### The first time: agents older than v0.7.0

An agent runs as an unprivileged account and cannot replace itself. The update needs the host's updater (the two systemd units above), which `keelson-agent install` sets up from **v0.7.0** on. So an agent from before v0.7.0, or one whose install did not set the updater up (`GET /v2/server/update` answers `404` or `available: false`), is updated **once the long way**, which also installs the updater. After that, every update is a click.

- A server the dashboard reaches: the *Update* page's SSH wizard asks for the SSH login again (never stored, host key confirmed first), uploads the carried binary, runs `install --upgrade` and stores the fresh client certificate.
- A server that connects out: the *Update* page shows `curl … | sudo sh -s -- --upgrade --code <fresh code>` ([relay](./relay.md#connecting-a-server-with-one-command)) to run on the server.

The page says so where it offers the long way, and one-click stays available as *Update another way* when you have it. A dashboard that carries a build between releases (not a `vX.Y.Z` release) only offers the long way: the updater installs releases only.

The dashboard says *different*, not *newer*, when two versions have no order it can rely on (a build named by a commit); with an agent that is ahead of the dashboard it says so and offers no downgrade: update the dashboard first.

### The agent API

| Request | Auth | What it does |
|---|---|---|
| `GET /v2/server/update` | read | `{available, state, phase, from, to, message, started_at, finished_at}`. `available` is true when the host's updater is installed. `state` is `idle`, `running`, `done`, `failed` or `rolled_back`. |
| `PUT /v2/server/update?version=vX.Y.Z&sha256=<hex>` | signed | The raw body is the agent binary for this machine. `409` when the updater is missing or an update is already running; `400` when the checksum, the version or the file does not fit. Answers the update as `running`. |
