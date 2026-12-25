# Security model

Two components hold power. An agent with access to the Docker socket is root-equivalent on its server, so it signs writes, audits every change, grants project files no privilege they were not given and exposes nothing that does not need to be public. The dashboard holds a credential for every agent, which makes it the most valuable target in the system, and it is hardened for that.

## The agent

- **Per-agent identity.** Each server has its own credentials: a token, a deploy secret and, for a directly reached agent, a certificate authority. Nothing is shared across servers.
- **Two levels of API access.** Reading needs the bearer token. Anything that changes something (`POST`, `PUT`, `PATCH`, `DELETE`) needs an HMAC signature keyed with the deploy secret, with a timestamp (5 minutes), a replay check and an optional idempotency key. Being able to read the API never lets you change anything, and the two secrets must differ. See [API](./api.md#signed-requests).
- **A dashboard that holds no deploy secret is read-only.** The agent itself always acts; the read-only mode is the dashboard's, for a server it was given the token of and not the secret.
- **Credentials can be replaced without SSH.** One action of the dashboard gives a server a new token and deploy secret, and a new client certificate or connection credential, in two steps that cannot leave the two out of step ([Servers](./servers.md#rotating-a-servers-credentials)). Only a request signed with the deploy secret can start one: the read token alone cannot. The agent renews its own server certificate before it ends.
- **Mutual TLS for a directly reached agent** (TLS 1.3 only). Every request without a verified client certificate gets `401` before any handler runs. The one exception is `POST /v2/enroll`, whose only credential is a single-use code ([Servers](./servers.md#enrolling-the-dashboard-with-a-one-time-code)). An agent that connects out has no listener at all for the dashboard ([Agents that connect out](./relay.md)).
- **A deploy request names a version, never a repository.** The image repository comes from the project file, so a caller of the API cannot make the agent run an arbitrary image. The one route that installs image content is the signed artifact import (`PUT /v2/artifacts/import`): it needs the deploy secret, and the archive must hash to the SHA-256 in the signed address.
- **Project files cannot grant themselves privileges.** What a project asks beyond the ordinary is refused unless the server file allows it with `platform.allow`: `host_steps` (a step or job that runs a command on the host), `docker_privileged`, `docker_socket` (a volume of `docker.sock`; a bind of `/` is never allowed) and `docker_host_namespaces`. Whoever writes a project file on a server is not thereby root on it. See [Configuration](./configuration.md).
- **Secrets are write-only.** A value travels in the request that sets it and is never returned: the API lists names and dates, and the types the agent answers with carry no secret value. Secrets and the secret half of connections are stored in files of mode `0600` in the data directory, outside the configuration files, which never hold a value. Secrets are kept out of logs, events, errors and the audit log; the output of steps and builds has the values of the variables replaced by `[redacted]`, except those of names that are public by convention (`NODE_ENV`, `PORT`, `HOSTNAME`, `TZ`, `NEXT_PUBLIC_*`, `VITE_*` and the like), which a browser or a log shows anyway. A command the agent runs on the host does not inherit the agent's `KEELSON_*` variables. See [Environment variables and secrets](./environment.md) and [Connections](./connections.md).
- **Every change is audited.** Each signed request that changes something is recorded on the agent with its time, actor label, peer address, route, action, status and a detail, and what a request carried (a secret, an identity) is never part of it. `GET /v2/audit` reads it.
- **Backups are encrypted to keys the agent never holds**, and a restore asks for the secret key each time ([Databases and backups](./databases.md)).
- **Builds run repository code.** A build executes the repository's Dockerfile on the building server, so enable it only for repositories you would trust with that Docker engine. A server refuses a build above its limits (`platform.build_limits`: memory, CPUs, timeout, source size, allowed source hosts, no host network unless granted). Fork pull requests never build ([Builds](./builds.md)).
- **The listener is bounded.** A ten-second handshake deadline, 256 connections, 32 streams, 64 KiB request bodies (2 MiB for documents and secrets) and a lock on the data directory keep a stuck peer from starving the API.

## The dashboard

- **The browser never talks to an agent.** Pages and streams go through the dashboard's own server, which holds the credentials. Live logs, stats and deployment events are relayed as Server-Sent Events, and closing the tab closes the upstream stream.
- **Secrets are encrypted at rest** (AES-256-GCM) with a key derived from `KEELSON_DASHBOARD_KEY`. They are write-only in the UI and are never sent to the browser or shown again.
- **Each person their own sign-in, with a second factor.** The owner, and every [account](../accounts.md) added, has a password, a second factor and sessions of their own. The role and the projects of an account are checked on the server for each page, action and live update; what does not say who it is for is for admins only. The password is stored as a scrypt hash. After it, sign-in can require an authenticator code (TOTP) or a recovery code. A passkey (WebAuthn, user verified) signs in on its own. `KEELSON_REQUIRE_2FA=true` refuses sessions that did not go through a second factor.
- **Sessions live in the database.** You can list and revoke them. A session goes idle after 7 days and ends after 30. A revoked session stops working on the next request, for pages and APIs alike, and the live streams it has open end within seconds. Changing the password signs everyone out.
- **Sensitive changes can ask for the password and the second factor again; this is off by default** (`KEELSON_STEP_UP=on` turns it on; the unlock lasts ten minutes). It covers what decides what runs on a server or where it is reached: adding, importing, installing or removing a server, creating a project from a repository, an edit of a project or server file that is not only a schedule, timeout or count (a service's image, command, volumes, routes, the connections it uses), removing a service or a project, restoring a version or using the raw editor, secrets, connections, a DNS record, the GitHub webhook secret, downloading a copy of the dashboard's database and adding or removing a second factor or a passkey. Deploying, rolling back, promoting and approving are day-to-day work and never ask. A test fails when a new action that changes something neither asks nor is on a reviewed list. With it off, a signed-in session can make those changes directly: an attacker who steals a session cookie can change what runs on every server.
- **Failed attempts are throttled across restarts.** The limit is five failures in 15 minutes per client, where a client is an IPv4 address or a whole IPv6 /64, so rotating addresses inside a network does not give fresh attempts. Set `KEELSON_TRUST_PROXY=true` behind a reverse proxy so clients are told apart. A sign-in that passed the password has five tries at the second factor, then the password is asked again. 30 wrong second-factor codes in 15 minutes from anywhere slow every address down until the guessing stops. API tokens failing share the same throttle, under their own key. The dashboard logs a warning at start when it is served over https without a trusted proxy.
- **Audit log.** It records sign-ins, failures, security changes and revocations, and what an API token did or was refused. The Security page shows it.
- **Response hardening.** A nonce-based content security policy, `X-Frame-Options: DENY`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, HSTS over https, and an optional IP allowlist (`KEELSON_ALLOWED_IPS`).
- **Every entry point checks the session itself**: pages, server actions and stream endpoints. The proxy that redirects to the login page is a convenience, not the only check.
- **Little is public.** Without a session the dashboard answers the sign-in, what checks its own credential (the API, webhooks, machines that connect) and the [status pages](../dashboard.md#status-pages) you published, which show the names you typed and nothing of what is behind them.
- **Changes are signed** with the server's deploy secret exactly as the agent expects ([API](./api.md#signed-requests)). The dashboard has no other way to change a server.
- **API tokens are narrow.** A token has a scope (`read`, `deploy`, or `config`, each including the one before), an expiry and optionally a list of servers. Only a hash of it is stored. The REST API and the MCP server never read a secret value and cannot manage tokens ([API](./api.md#the-dashboards-operator-api), [Hosting](../hosting.md)).

[Hosting](../hosting.md) covers running the dashboard safely (master key, reverse proxy, allowlist, backups). The MCP server has its own [threat model](../mcp.md).

## Suspected leak

If a password, a token, a laptop or a copy of the dashboard's data may be in the wrong hands:

1. **Take back the access.** *Settings → Security → Suspected leak → Revoke all access*, and type `revoke`. It signs every other session out, revokes every API token, and drops the sign-ins that were under way and the unused enrolment codes of servers that connect out. Each part is written to the audit log. Without a browser, or when you cannot sign in, do the same on the dashboard's machine; no session is kept:

   ```bash
   docker compose exec dashboard node scripts/revoke-access.ts   # in /opt/keelson; --yes skips the question
   ```

   Outside Docker, `pnpm run revoke-access` in `dashboard/`, with `KEELSON_DASHBOARD_DATA_DIR` set as for the dashboard.
2. **Rotate the servers' credentials.** The same section then offers *Rotate all servers*: one after the other, with what happened to each. A server that does not answer keeps its old credentials until you rotate it from its *Settings* tab.
3. **Replace what is not handed out by the dashboard**, as far as the leak reaches:

   | What | How |
   |---|---|
   | The operator password | Set a new `KEELSON_ADMIN_PASSWORD_HASH` ([Hosting](../hosting.md#lost-password)). |
   | Second factors | In *Settings → Security*, remove passkeys you do not recognise, set the authenticator up again and make new recovery codes. |
   | The master key (`KEELSON_DASHBOARD_KEY` or the key file), with a copy of the database | Everything stored in it is exposed: rotate every server, then replace each connection secret, the GitHub App key and webhook secret and the Cloudflare token where they were issued. |
   | Connection secrets (registry, chat, backup storage) and the secrets of your projects | Revoke them where they were issued and set the new values. Keelson never shows them, but whoever holds a server's deploy secret can deploy something that reads them. |
   | The server itself | New credentials do not help against someone who is root on it: reinstall the machine. |

4. **Look at what happened.** *Activity* (security events) and each server's audit log (`GET /v2/audit`) name the actor and the address of every change.

## Image scanning

With `platform.image_scan` in the server's file, or *Scan the images* on the server's *Images* tab, the agent looks for known vulnerabilities in the image of every running container, managed by Keelson or not: when it first sees the image, then every day. The scan only reports: no running service is stopped or changed, and a deployment is refused only for a service that [asks for it](#refusing-vulnerable-images). A critical vulnerability that an update fixes shows in the machine's health and in *Needs attention*, and is told once on the server's channels ([`image.vulnerable`](./notifications.md#events)); the others are listed on the tab only, because nearly every image has some.

The scanner is [Trivy](https://trivy.dev), a third-party program that is shown everything an image holds. The agent treats it as such:

- It is pulled by digest, never by tag. A new Trivy comes with a new agent.
- It never gets the Docker socket. The agent gives it a copy of the image as a file, deleted after the scan.
- It never has the network and an image at once. One run downloads the database of vulnerabilities and has nothing to read; the scan itself runs with no network at all.
- Both run as the agent's own user, without capabilities, on a read-only root, with one CPU and 1 GiB of memory.

It needs 5 GiB of free disk to start: the database takes 2 GiB, and its update needs room for two. The database is public and downloaded from `mirror.gcr.io`; nothing about your images is sent anywhere. Turning the scan off deletes the database and the results, unless a service refuses vulnerable images: then they stay for its deployments.

### Refusing vulnerable images

A container service can have its deployments refuse an image with known vulnerabilities:

```yaml
run:
  vulnerabilities:
    block: critical        # critical, or high (which includes critical)
    on_error: fail         # fail (default) or allow, when the image cannot be judged
    ignore:
      - id: CVE-2026-1234
        reason: not reachable, the parser is not exposed
        until: 2027-03-01  # optional: the last day it is accepted (UTC)
```

The image is scanned once it is built or pulled, **before anything starts and before any `before_activate` step** (step `scan`). Only a vulnerability that a newer version of its package **fixes** refuses it: nothing can be done about the others by deploying something else. The log of the deployment has the counts and each vulnerability that refuses it (at most 20), with the package, the installed version and the one that fixes it. A refused deployment changes nothing: the version that serves keeps serving.

- **Never refused:** a rollback, and a deployment of the very image that serves already (a configuration change, a restart of the same version). Containers the agent restarts by itself are not deployments. Deploying an older version by its tag, or retrying a refused deployment, is judged like any other.
- **Builds on another server** (`build.on`) are judged by the server that runs the service, once it has the image. Previews inherit the gate like every `run` setting.
- **Reused results.** An image is not scanned again while what is known of it was found with a database no older than `platform.image_scan.every` (24 hours when the scan is off). Otherwise the database is updated and the image scanned, one scan at a time on the server: a deployment waits for the one under way. This works with `platform.image_scan` off.
- **When it cannot be judged** (the database cannot be downloaded or is more than seven days old, less than 5 GiB of disk is free, the scan fails or takes more than 30 minutes), the deployment fails and says why. With `on_error: allow` it goes on and the log says the image was not checked. Without network, a database from the last seven days still judges.
- **`ignore`** accepts a vulnerability, with why and optionally until when; after `until` it counts again. An accepted one also stops asking for attention: when every service that runs an image accepts it, it is left out of the machine's health, and the *Images* tab shows it as accepted. The tab's *Accept* button writes the entry in the project's file. `ignore` can be used without `block`.

An agent from before this refuses a file that has `run.vulnerabilities`: update the agent first.

## Known limits

- **An admin can do everything.** Roles separate viewers and deployers from admins, not admins from one another. A deployer decides which version of a project runs, so what its code can reach on the server, they can too. The agents know nothing of accounts: they trust the name in the dashboard's signed requests.
- **The master key lives beside the database** unless you give it in `KEELSON_DASHBOARD_KEY`, so a copy of the whole data volume contains both. *Settings → Backup* never includes the key.
- **Secrets on an agent are files, not encrypted.** They are mode `0600` and readable by the agent's account, which already holds the token and the deploy secret and is root-equivalent through the Docker group.
- **A replayed GitHub webhook** with a new delivery id is not caught by deduplication, because GitHub's signature covers the body, not the id. A delivery can only start what a push or pull request would.
- **The actor label** a client sends with a signed request (the name the audit log shows) is not part of the signature. It is a label, not an identity.
- **No audit retention policy** on the dashboard: its log grows until you prune it.
- **The binary download route** (`/api/relay/binary`) carries the one-time connect code in its query string, which a reverse proxy may log. The code works once and expires.
- **An unredeemed enrolment code leaves a client key on disk** for up to its lifetime ([Servers](./servers.md#where-the-client-certificate-comes-from)).
- **Release artefacts are not signed.** CI scans the dependencies on every change (`govulncheck` for the agent, `pnpm audit` for the dashboard and the MCP server). A release carries build provenance and a `SHA256SUMS` file. The scan is not a guarantee, and a new advisory is only noticed when CI next runs.
- **Requirements and support.** Servers need Linux with systemd and a Docker engine. The agent and its installer have been exercised on Debian 12 and 13. Other distributions are not verified, and hosts with SELinux enforcing, rootless Docker or podman are not supported. Binaries are built for amd64 and arm64. The MCP server is built from source ([MCP](../mcp.md)).
