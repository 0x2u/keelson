# Dashboard settings

Every setting of the dashboard, and what happens behind its buttons. To install and run it, see [Hosting](../hosting.md).

## Settings

Put them in `dashboard.env`, beside `compose.yaml` (in `/opt/keelson` by default). Then run `docker compose up -d` there.

| Variable | Meaning |
|---|---|
| `KEELSON_PUBLIC_URL` | The https address of the dashboard. GitHub, passkeys and *Add server* need it. The installer sets it with `--domain`. |
| `KEELSON_DASHBOARD_KEY` | The master key: 64 hex characters. **If you lose it, the stored credentials cannot be read.** Without this variable, the key is made at setup and kept in `/data/master.key`. |
| `KEELSON_ADMIN_PASSWORD_HASH` | The owner's password, as a scrypt hash. It wins over the one chosen at setup. Changing it closes every session. |
| `KEELSON_REQUIRE_2FA` | `true`: everybody needs a second factor. |
| `KEELSON_STEP_UP` | `on`: sensitive changes ask for the password again. Off by default. |
| `KEELSON_ALLOWED_IPS` | The only addresses that may reach the dashboard, such as `203.0.113.7, 10.0.0.0/8`. Needs `KEELSON_TRUST_PROXY=true`. |
| `KEELSON_TRUST_PROXY` | `true`: read the visitor's address from `X-Forwarded-For`. Only behind a proxy that overwrites that header. Without it all visitors share one sign-in limit, so somebody can lock you out. |
| `KEELSON_TRUSTED_HOPS` | How many proxies are in front. 1 by default, 2 for Cloudflare before a reverse proxy. |
| `KEELSON_CLIENT_IP_HEADER` | A header your proxy sets to the real address, such as `CF-Connecting-IP`. Used before `X-Forwarded-For`. |
| `KEELSON_UPDATE_CHECK` | `off`: never ask GitHub for the latest version. Also removes the update button. |
| `KEELSON_INSECURE_COOKIES` | `true`: allow plain http, for local use. Ignored when the public address is https. |
| `KEELSON_DASHBOARD_DATA_DIR` | Where the database is. `/data` in the image. |
| `KEELSON_AGENT_BIN_DIR` | Where the agent binaries are. `/app/agent-bin` in the image. |
| `KEELSON_RUN_DIR` | The folder shared with the helpers of the host. `/run/keelson`. |

For the installer:

| Variable | Meaning |
|---|---|
| `KEELSON_VERSION` | In `/opt/keelson/.env`: the version that runs. Use a fixed `vX.Y.Z` in production. `latest` moves at each `docker compose pull`. |
| `KEELSON_PORT` | The local port. 3000 by default. |
| `KEELSON_IMAGE`, `KEELSON_RELEASE_URL` | For tests: a local image, or another place to download from. |
| `KEELSON_PUBLIC_IP`, `KEELSON_TLS_INTERNAL=1` | For tests without Internet: a fixed address, and Caddy's own certificates. |

## Run the image yourself

```bash
docker run -d --name keelson-dashboard --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  --env-file keelson-dashboard.env \
  -v keelson-dashboard-data:/data \
  ghcr.io/0x2u/keelson-dashboard:latest
```

`keelson-dashboard.env`:

```bash
KEELSON_DASHBOARD_KEY=...            # pnpm run generate-key: 64 hex characters
KEELSON_ADMIN_PASSWORD_HASH=...      # pnpm run hash-password: 12+ characters
KEELSON_PUBLIC_URL=https://keelson.example.com
KEELSON_TRUST_PROXY=true             # you are behind a reverse proxy
```

Put a reverse proxy with HTTPS in front. It must not buffer or cut `/api/relay/connect`, which agents keep open.

The one-click update, *Use this machine* and *Settings, Address* need the installer.

## Setup and the master key

- Until setup is done, every page leads to `/setup`, and the API answers 503.
- The setup token is valid for 24 hours. Each start makes a new one, and setting the password uses it up.
- With `KEELSON_ADMIN_PASSWORD_HASH` set, there is no setup page.
- With `KEELSON_DASHBOARD_KEY` set, no key file is made and no recovery file is offered.
- **A key beside the database protects less:** whoever reads the volume reads both. For more, keep the key in `KEELSON_DASHBOARD_KEY`, from a secret manager or a file only root can read.

## Copies of the data

- A copy leaves out the master key, the owner's password and the sessions.
- The credentials in it stay encrypted with the master key.
- Automatic copies are named `_dashboard/<name>-<date>.db.gz.age`. A copy that fails is tried again every hour, and that server sends `job.failed` once a day until it works.
- The agent that keeps them must be v1.0.0 or newer.

## Sessions and sign-in

- A session ends after 7 days without use, and after 30 days at most.
- Five failures in 15 minutes block a visitor for a while. This covers passwords, second factors, setup tokens and API tokens.
- The session cookie is `SameSite=Strict`. A link from another site goes once through a small page of the dashboard, so that you stay signed in. A form, a frame or a call from another site never gets the cookie.

## The helpers on the host

The dashboard's container has no access to Docker or to the host. For the few things that need it, it writes a small request file in `/opt/keelson/run`. A systemd unit reads it and does the work as root.

| Button | Request | Unit | Log |
|---|---|---|---|
| **Update to vX.Y.Z** | `update-request.json` | `keelson-update` | `update.log` |
| **Use this machine** | `connect-request.json` | `keelson-connect` | `connect.log` |
| *Settings, Address* | `address-request.json` | `keelson-address` | `address.log` |

The host does not trust these files:

- It reads one value from each, checks its exact form, and ignores the rest.
- It runs one request at a time, and deletes it first, so a failure does not repeat.
- Keep `/opt/keelson/run` writable by root and the dashboard only.

### One-click update

1. The host checks the version: a published `vX.Y.Z`, newer than the current one. No downgrade and no pre-release.
2. It copies the database, downloads that release's installer and runs it.
3. If the new dashboard is not healthy after about a minute, it puts back the settings, the database and the old version, from the image already on the machine.

The result is in `run/update-status.json`. If going back also fails, read `update.log`, then run `docker compose up -d` in `/opt/keelson`.

Files come from GitHub releases over https. They are not signed.

### Use this machine

1. The dashboard makes a code that works once, for 30 minutes.
2. The host runs the same command as *Add server*, with that code. The address comes from its own settings, not from the request.
3. The agent installs, calls the dashboard and appears under the name of the machine.

It refuses when an agent is already installed (`/etc/keelson` or the `keelson-agent` service exists), or when Docker is missing.

The agent can run any container, which amounts to root on the machine. So a dashboard that manages its own machine can control it.

## GitHub App

*Connect GitHub* uses GitHub's [manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest). The App is private: only its owner can install it. Its key and webhook secret are stored encrypted.

| | |
|---|---|
| Permissions | Contents: read. Pull requests: read. Actions: read. Metadata: read. Commit statuses: read and write (to show a [preview](./previews.md) on its pull request). |
| Events | Push, workflow run, pull request. |
| Webhook | `<your dashboard>/api/webhooks/github` |

- Connecting again replaces the App. Delete the old one on GitHub.
- *Disconnect* deletes the stored key.
- Only github.com is supported, not GitHub Enterprise Server.
- After a move, edit the App's *setup URL* on GitHub yourself: the dashboard cannot change it.

### A webhook by hand

Without the App, open *Advanced / manual setup* in *Settings, Integrations*:

1. Paste a fine-grained personal access token, read-only on Contents, Actions and Metadata.
2. Generate a webhook secret. It is shown once.
3. In the repository on GitHub, open *Settings, Webhooks, Add webhook*:

| Field | Value |
|---|---|
| Payload URL | `https://<your dashboard>/api/webhooks/github` |
| Content type | `application/json` |
| Secret | the one you generated |
| Events | Pushes, Workflow runs, Pull requests |

### What GitHub's events do

| Event | Result |
|---|---|
| Push to a branch | Deploys the services whose `on.push` names the branch, or uses the project's. With `paths`, only when one of those files changed. |
| Push of a tag | Deploys the services whose `on.tag` matches. |
| Workflow run | Deploys the services whose `on.workflow` names it. It must have succeeded on the project's branch, not from a pull request or a fork. |
| Pull request opened or updated | Creates or updates the preview `pr-<number>`, if the project has a preview model, and shows it on the pull request. Never from a fork. |
| Pull request closed | Deletes its preview. |

- The signature is checked before the content is read. A wrong one gets 401.
- The same event received twice deploys once.
- If a deployment could not start, GitHub shows the delivery as failed. *Redeliver* tries again only what failed.
- This endpoint is public. A firewall rule in front of it is a good idea.

## Answers to an API token

| Code | Meaning |
|---|---|
| 400 | A wrong parameter or body. |
| 401 | The token is missing, wrong, expired or revoked. |
| 403 | The token may not do this, or not on this server. |
| 404 | No such server or object. |
| 429 | Too many failures. `Retry-After` says when to try again. |
| 502 | The agent does not answer. |

An agent's own refusal is passed on with its message. Every answer is JSON, and errors are `{"error": "..."}`.

- Every change made with a token is in the audit log, as `token:<name>`.
- The dashboard's own audit log needs a token that is not limited to some servers.
- No answer ever holds a secret, a key or a certificate.
