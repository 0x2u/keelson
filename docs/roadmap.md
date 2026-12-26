# Roadmap

Where Keelson is going. It is a direction, not a promise: nothing here has a date. What does not work today is in [Known limits](./limitations.md).

The goal: run a whole infrastructure from the console, without connecting to a server.

| Layer | What | State |
|---|---|---|
| **Run** | Deploy, roll back, domains, secrets, jobs, backups | Done |
| **Operate** | See, secure and update servers | In part |
| **Provision** | Create the servers themselves | Later, no design yet |

## 1.0

The first version with a [compatibility promise](./stability.md): your files, your scripts and your API calls keep working in every 1.x.

## Next: manage a server from the console

1. **Restart button.** Today the console says *Restart needed* and gives the command. It should do it: say what stops, wait for running work, then check that everything came back.
2. **System updates.** Install them from the console, all or security only, in a time window you choose.
3. **Move services first.** Before a restart, start them on another server and send the traffic there. Only for services that keep nothing on disk, to begin with.

These actions need root. Each will be a named action, never a free command. It is off until you turn it on for a server, asks for a password, and is recorded. There will be no remote terminal.

## Easier setup

| | |
|---|---|
| **Cloudflare** | Open its token page with the right permissions, then paste one token. |
| **GitHub without a public address** | Sign in with a one-time code. |
| **AI assistant** | Choose the tool, get the token and the settings to paste. |
| **S3** | Presets for AWS, Cloudflare R2, Backblaze and Scaleway, with a test. |
| **Second factor** | One guided screen. |
| **Settings as a form** | Edit the common keys of a project without YAML. |

## Later

**See**

- Search the logs of all services at once, and read JSON logs.
- Send logs to Loki, OTLP or syslog.
- Goals per service (availability, response time) with alerts.
- Memory and processor trends. Incidents written on status pages.

**Secure**

- One page for every finding, across servers.
- Look for secrets in repositories and images.
- Check signatures of images. Give a list of what an image contains (SBOM).
- Send the audit log elsewhere, and make gaps in it visible.

**Update**

- Say what changes in an image update. Update staging first, then production.
- Propose an update when a vulnerability has a fix.
- Upgrade the managed PostgreSQL, with a backup and a test first.

**Work together**

- Rights per service and per environment.
- Choose who is told about what, and when.
- Project files read from a Git repository.

**Reach further**

- MySQL, MariaDB, Redis and MongoDB.
- Fill the database of a preview with a copy of another one, without its personal data.
- GitLab, Gitea and Forgejo.
- Replicas on several servers.
- BuildKit and build secrets.
- Docker Compose import. Kubernetes and Nomad.

## Rules for every item

- Off by default when it acts alone.
- It can be undone, and leaves a trace.
- It works with one server and no extra service.

Something missing? [Open an issue](https://github.com/0x2u/keelson/issues).
