# Notifications

Notifications cover operations only: a deployment that did not go through, a service that is down, a certificate about to expire. Business events such as a new order belong in the application. The agent sends them, not the dashboard, because the dashboard may be off when something breaks.

Channels are [connections](./connections.md): the non-secret half (a chat id, a URL) is declared in `server.yaml`, the secret half (a token, a signing secret) is written, write-only, on the server.

```yaml
schema: 2
kind: server
server: node-a
connections:
  telegram/ops:  {type: telegram, chat_id: "-1001234567890"}
  webhook/pager: {type: webhook, url: https://hooks.example.com/keelson}
  heartbeat/hc:  {type: heartbeat, url: https://hc-ping.com/your-uuid, every: 5m}
notifications:
  name: node-a                     # how this server is called in messages (default: the server's name)
  events: [deployment.failed, deployment.rolled_back, deployment.rollback_failed, service.down, service.recovered, job.failed]
  channels: [telegram/ops, webhook/pager, heartbeat/hc]
  thresholds: {disk_percent: 90, memory_percent: 90, cert_warn_days: 14}
  cooldown: 30m
```

A server file without a `notifications` section sends nothing. A section without `channels` only logs, and the validator warns about it.

| Key | Default | Meaning |
|---|---|---|
| `name` | the server's name | How this server is called in messages. |
| `events` | the [default list](#events) | The events sent. An empty `events: []` sends nothing. |
| `channels` | none | Connections that receive the events, as `<type>/<name>`. |
| `thresholds.disk_percent` | `85` | The share of a filesystem in use from which `disk.high` is raised (1 to 100). |
| `thresholds.memory_percent` | `90` | The share of memory in use from which `memory.low` is raised, so 90 means 10% left (1 to 100). |
| `thresholds.cert_warn_days` | `14` | How many days before a certificate runs out `certificate.expiring` is raised (1 to 365). |
| `thresholds.traffic_error_percent` | `5` | The share of a host's requests answered with a 5xx, over 5 minutes, from which `traffic.errors` is raised (1 to 100). Needs the proxy's [access log](./proxy.md#platformproxy). |
| `thresholds.traffic_min_requests` | `20` | How many requests a host must have served over those 5 minutes to be judged. |
| `cooldown` | `5m` | How long after a `service.down` the next one for the same service is held back. `0s` is off. |

## Channels

A channel is a connection whose type is meant for notifications:

| Type | Fields | Sends |
|---|---|---|
| `telegram` | `token` (secret), `chat_id`, `api_url` (set it for a self-hosted Bot API server) | A message to the chat, HTML with every dynamic part escaped. |
| `slack` | `token` (secret), `signing_secret` (secret), `app_id` | A message with `chat.postMessage`. The channel is the **name of the connection**: `slack/alerts` posts to `#alerts`, so invite the app there (or give it the `chat:write.public` scope). |
| `webhook` | `url`, `secret` (secret, optional) | The event as JSON, below. Any 2xx answer is success. |
| `heartbeat` | `url`, `every` (default `5m`, 30 s at least) | A ping at an interval, with no event: an outside dead-man switch. Only the server can use one, not a project. |

An `smtp` connection exists, but it names no recipient, so it cannot be a notification channel yet: naming one is refused with that reason. A `discord`, `registry`, `s3` or `postgres` connection is refused as a channel by the validator.

**Webhook payload.** The body is `{"type", "severity", "server", "ref", "time", "title", "message", "deployment_id", "version"}` as JSON (empty fields left out; `ref` is `{project, service, env}`, absent for an event about the server), with the headers `X-Keelson-Event` and, if a secret is set, `X-Keelson-Signature: sha256=<hex HMAC-SHA256 of the body>`.

The heartbeat is the only way to learn that a whole server is gone, since nothing local can report its own death. Point it at a service that alerts you when the pings stop.

## Projects

A project may override where its own events go:

```yaml
schema: 2
project: shop
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    run: {port: 3000, health: {path: /healthz}}
routes:
  - {host: shop.example.com, to: web}
notifications:
  channels: [telegram/shop-alerts]     # replaces the server's channels for this project
  events: [deployment.failed, service.down]   # replaces the server's events for this project
```

| Key | Meaning |
|---|---|
| `channels` | Connections of the server that receive this project's events instead of the server's channels. A connection the server does not have, or whose secret is not set yet, is skipped, and the alerts fall back to the server's channels, never to nothing. A `heartbeat` is refused. |
| `events` | The events this project raises instead of the server's list. |

What is about the server itself (disk, memory, engine, the agent, the dashboard link, certificates) is not about a project and goes to the server's channels.

## Events

| Event | When | Default |
|---|---|---|
| `deployment.succeeded` | A deployment succeeded. | off |
| `deployment.failed` | A deployment ended without touching the serving version (bad version, failed pull or build, health check refused). | on |
| `deployment.rolled_back` | The new version failed and the previous one is serving again. | on |
| `deployment.rollback_failed` | The new version failed **and** the previous one could not be restored: the service may be down. | on |
| `deployment.pending_approval` | A deployment waits behind a manual `gate`. | on |
| `service.down` | A container service has been not running, restarting in a loop, unhealthy or gone for three checks in a row (15 s apart). Never for a service stopped with `enabled: false`. | on |
| `service.recovered` | The service is back; the message says how long it was down. | on |
| `job.failed` | A job has failed `alert_after` times in a row (default 1). Sent once per streak; again at the next failed run (at least 15 minutes later) when the alert did not get through, and again every `realert_after` (24h by default, `0s` never) while the streak goes on. An HTTP job's response body is never in the message. | on |
| `job.recovered` | A job that had raised `job.failed` succeeded again. | on |
| `job.missed` | Scheduled runs did not happen because the agent, or the server, was not running (found when the agent starts). With `catch_up: true` on the job it then runs once, late. | off |
| `certificate.expiring` | The certificate the proxy serves for one of this server's names runs out in `cert_warn_days` days or fewer. Said once at the threshold and again at 7, 3, 1 and 0 days, critical from 3 days. | on |
| `certificate.renewed` | A name that had been announced is served with a certificate that runs well past the threshold again. | on |
| `proxy.drifted` | The proxy no longer served what the agent had applied (it restarted empty, or something edited it) and the agent applied its routes again. At most one message an hour while the drift lasts. | on |
| `traffic.errors` / `traffic.recovered` | A host answers `traffic_error_percent` or more of its requests over 5 minutes with a 5xx (critical from 50 %) / is back under half of it, or served nothing for 5 minutes. Needs the proxy's access log. | on |
| `image.outdated` | Images that run here have an update, all in one message. The same image is not told again within a week. Needs [`platform.image_updates`](./servers.md#image-updates). | on |
| `engine.down` / `engine.recovered` | The Docker engine stopped answering for three probes 15 s apart / answers again. | off |
| `disk.high` / `disk.recovered` | The filesystem that holds Docker's data or the agent's is more than `disk_percent` full, and back 5 points below. | off |
| `memory.low` | Memory in use passes `memory_percent`; it re-arms 5 points below. | off |
| `agent.started` | The agent (re)started: a reboot or a crash loop shows. At most one a minute; the others are in the history as *suppressed*. | off |
| `dashboard.unreachable` / `dashboard.recovered` | An agent that connects out to the dashboard has had no link to it for three minutes / is talking to it again. The services keep running and their alerts keep coming. | off |

Without `events`, the events marked *on* are sent. An event marked *off* is sent only when `events` lists it. `events` takes names from this table only: any other name is refused. A preview's deployments do not raise `deployment.*` events.

### Certificates

Every six hours (and two minutes after the agent starts) the agent opens a TLS handshake on `127.0.0.1:443` for each name this server serves, and reads the date on the certificate it is given. That is the certificate a visitor gets, without DNS, Cloudflare or the network in the way. It is not verified, since the watch is about the date. A name the proxy does not answer for (TLS somewhere else, a server with no proxy) raises nothing: a proxy that is down is what `service.down` and `proxy.drifted` are for.

This catches what Caddy's own renewal cannot tell you about: a certificate file you installed yourself (a Cloudflare origin certificate), an ACME renewal that keeps failing, a name whose DNS moved away.

### Alert cooldown

`cooldown` holds back a second `service.down` of a service that came back less than that long ago: a flapping service sends one pair of messages per cooldown (a service still down when the cooldown ends is announced then). A service that is being deployed is not watched, a container whose health check is still `starting` gets no verdict, and an alert needs three bad checks in a row, so a quick restart stays quiet.

## Testing and history

`keelson-agent notify-test [--config-dir DIR] [--data-dir DIR]` sends a test message on every channel of the server file and reports which ones work, so a mistyped token is found now and not during an incident. `POST /v2/notifications/test` (signed) does the same through the running agent and answers `{channels: [{channel, ok, reason?}]}` with `reason` one of the probe failures (`timeout`, `refused`, `rejected`, `unsupported`, `other`); the test is not stored in the history, and a test where every channel answers is recorded as an `alert` proof ([Databases](./databases.md#proofs)). A connection can also be probed alone with `POST /v2/connections/{type}/{name}/test`.

The agent keeps the last 200 notifications with how each delivery ended in `<data-dir>/notifications.json`, and serves them newest first at `GET /v2/notifications/history` (read token): `type`, `severity`, `server`, the `ref` it is about, `time`, `title`, `message`, `deployment_id`, `version`, `status` and `failed_channels` (the connections that failed, by name, never the error). The status is:

| Status | Meaning |
|---|---|
| `delivered` | Every channel got it. |
| `partial` | Some channels got it and others did not. |
| `failed` | No channel got it, after the retries. |
| `dropped` | The queue was full and it was thrown away before it was tried. |
| `no_channel` | It is selected and no channel is configured for it. |
| `suppressed` | The agent decided not to send it (a restart loop sends one `agent.started` a minute). |

The alert state of each job's failure streak is kept there too, so a restart neither forgets an alert that never arrived nor repeats one that did.

**What never got through is sent again.** Thirty seconds after channels come into force (at every start of the agent, and when a channel is added) the agent goes through its history for the events nobody ever saw (`failed`, `dropped`, `no_channel`), raised less than 24 hours ago and tried fewer than three times, and sends them again, oldest first, two seconds apart. The history keeps one line per event with how the last attempt went. An event the configuration no longer selects is left alone.

## How delivery behaves

- Delivery does not block the agent. Events go through a queue of 64 to a background worker; a channel that fails is retried three times, then given up with a log line. Other channels are not held back. If the queue is full the oldest event is dropped. Queued events are flushed at shutdown.
- A webhook URL or the Telegram API URL carries a secret, and Go puts the URL in network errors. The agent strips these, and channels appear in logs and in the history by connection name only.
- A change of the channels, events or thresholds in the server file takes effect without a restart.

Limits: an event raised while the agent is not running is never raised at all (the state it describes is seen again when the agent is back: a service that is still down is announced then), and an event still queued when the agent is killed is lost. There is no interactive bot: the dashboard does that job.
