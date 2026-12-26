# Security model

What protects your servers, what does not, and what to do after a leak.

**The two things to protect:**

- **The dashboard.** It can command every server. Give it a second factor and limit who reaches it: [checklist](../hosting.md#hardening-checklist).
- **Each server's deploy secret.** Whoever has it can deploy on that server. The agent controls Docker, which amounts to root.

## Suspected leak

A password, a token, a laptop or a copy of the dashboard may be in the wrong hands:

1. **Cut access.** *Settings, Security*, **Revoke all access**. It closes the other sessions and revokes every API token. If you cannot sign in, run this on the dashboard's machine:

   ```bash
   cd /opt/keelson && docker compose exec dashboard node scripts/revoke-access.ts
   ```

2. **Rotate the servers.** The same page then offers **Rotate all servers**. A server that is off keeps its old credentials until you do it from its *Settings*.
3. **Replace the rest**, as far as the leak goes:

   | What | How |
   |---|---|
   | Your password | [Reset it](../hosting.md#lost-password). |
   | Second factors | *Settings, Security*: remove unknown passkeys, set up the authenticator again, make new recovery codes. |
   | The master key, with a copy of the data | Everything stored is exposed. Rotate every server, then make new connection secrets, GitHub App and Cloudflare token. |
   | Secrets of connections and projects | Revoke them where they were made, then set the new ones. |
   | A server somebody was root on | Reinstall it. New credentials are not enough. |

4. **Look at what was done.** *Activity* shows each change, who made it and from where.

## Image scanning

Find known vulnerabilities in the images that run. Turn on **Scan the images** on the server's *Images* page, or set `platform.image_scan`.

- Every running image is scanned when first seen, then once a day.
- **It only reports.** Nothing is stopped or changed.
- A critical one that an update fixes becomes an alarm and a message. The others are only listed, because almost every image has some.
- It needs 5 GiB of free disk for its database.

The scanner is [Trivy](https://trivy.dev). It is pinned by digest and gets no access to Docker. It never has the network and an image at the same time. Nothing about your images leaves the server.

### Refusing vulnerable images

To refuse a deployment whose image has known vulnerabilities:

```yaml
run:
  vulnerabilities:
    block: critical        # or high, which includes critical
    on_error: fail         # or allow, when the image cannot be scanned
    ignore:
      - id: CVE-2026-1234
        reason: not reachable, the parser is not exposed
        until: 2027-03-01  # optional: the last day it is accepted
```

The scan happens before anything starts, so a refused deployment changes nothing. The log lists what refused it and the version that fixes it.

- **Only fixable vulnerabilities count.**
- **A rollback is never refused.** Neither is the image that already serves.
- **To accept one**, press *Accept* on the *Images* page. It writes the `ignore` entry for you, and also silences the alarm.
- **If the scan cannot run** (no network and a database over 7 days old, a full disk, over 30 minutes), the deployment fails, unless `on_error: allow`.
- **A result is reused** while its database is recent, so most deployments do not wait.
- **With a build on another server**, the server that runs the service decides.

## How the agent is protected

| | |
|---|---|
| **Read and write are separate** | Reading needs a token. Every change needs a signature made with the deploy secret, used once and valid for 5 minutes. |
| **Nothing shared** | Each server has its own token, secret and certificates. |
| **No open port by default** | The agent calls the dashboard. When it listens instead, TLS 1.3 with certificates on both sides is required. |
| **An API caller cannot choose the image** | A request names a version. The repository comes from the project's file. |
| **A project cannot give itself rights** | Running commands on the host, privileged containers or the Docker socket must be allowed in the server's file (`platform.allow`). Mounting `/` is never allowed. |
| **Secrets are write-only** | No answer returns one. Logs of builds and steps have their values replaced by `[redacted]`, except public ones such as `NEXT_PUBLIC_*`. |
| **Everything is recorded** | Each change, with who, from where and the result: `GET /v2/audit`. |
| **Backups cannot be read by the server** | They are encrypted to your key, which you give only to restore. |
| **Limits** | On connections, requests and builds, so that one client cannot block the rest. |

**A build runs the code of the repository on your server.** Only build what you trust. Pull requests from forks are never built.

## How the dashboard is protected

| | |
|---|---|
| **Your browser never talks to a server** | Everything goes through the dashboard, which holds the credentials. |
| **Encrypted storage** | Credentials are encrypted (AES-256-GCM) with the master key, and never shown again. |
| **Sign-in** | Password, then an authenticator code. Or a passkey alone. |
| **Rights** | Checked on the server for every page, action and live update. |
| **Sessions** | Each can be closed, and stops at once. They end after 7 days without use, 30 at most. |
| **Limits on guesses** | Five failures in 15 minutes per address. Many wrong codes slow everybody down. |
| **API tokens** | A scope, an end date and a list of servers. Only the hash is kept. |
| **Public pages** | Only sign-in, the [status pages](../dashboard.md#status-pages) you publish, and the addresses that check their own signature. |

[Unlocking before sensitive changes](../hosting.md#unlock-before-sensitive-changes) is **off by default**. Without it, a stolen session can change what runs on your servers.

## Known limits

- **An admin can do everything.** A deployer chooses which code runs, so they can do on the server whatever that code can.
- **The master key is beside the data** unless you set it in `KEELSON_DASHBOARD_KEY`. A copy of the whole volume then holds both.
- **Secrets on a server are plain files**, readable by root and the agent only.
- **Releases are not signed.** They come with their SHA-256 and build provenance.
- **The name in a server's audit log** is given by the caller. It is a label, not a proof.
- **The dashboard's log is never pruned.**

The [MCP server](../mcp.md#4-use-it-safely) has its own advice. To report a problem, see [SECURITY.md](https://github.com/0x2u/keelson/blob/main/SECURITY.md).
