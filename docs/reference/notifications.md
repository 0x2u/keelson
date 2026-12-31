# Notifications

Get a message when a deployment fails, a site goes down or a disk fills up. Each server sends its own, so alerts work even when the dashboard is off.

## Set it up

1. In *Settings, Connections*, add a channel: [Telegram](#telegram), Slack, [mail](#mail) or a webhook.
2. In *Settings, Notifications*, choose it for each server.
3. Press **Send a test**.
4. Press **Add links**, so that each message links to the page it is about.

With no channel, nothing is sent.

### Telegram

1. In Telegram, send `/newbot` to [@BotFather](https://t.me/BotFather) and copy the token it gives you.
2. In *Settings, Connections*, choose Telegram and paste the token.
3. Open the bot's link and press *Start*. For a group, add the bot to it and write a message there.
4. Choose the chat in the list. A test message arrives, and the connection is saved.

If the bot is already used by another program, make a new one, or type the chat's number under *Advanced*.

### Slack

- **An incoming webhook** is enough for alerts. Make one [at Slack](https://api.slack.com/messaging/webhooks) and paste its address (type `slack_webhook`).
- **A bot token** (type `slack`) posts to the channel named like the connection: `slack/alerts` posts to `#alerts`. Invite the bot there.

### Mail

```yaml
connections:
  smtp/alerts: {type: smtp, host: smtp.example.com, username: alerts@example.com, to: "ops@example.com, me@example.com"}
notifications:
  channels: [smtp/alerts]
```

| Key | Default | Meaning |
|---|---|---|
| `host` | | The mail server. |
| `port` | `587` | 465 and 2465 use TLS from the start. Others must offer STARTTLS. |
| `username`, `password` | none | The password is a secret of the connection. |
| `from` | `username` | The sender. |
| `to` | | The recipients, separated by commas. Required. |

Without encryption nothing is sent, except to a mail server on the same machine. If one address is refused, the whole message fails, so that you notice.

## Events

Sent by default:

| Event | When |
|---|---|
| `deployment.failed` | A deployment failed. What served still serves. |
| `deployment.rolled_back` | The new version failed, and the previous one is back. |
| `deployment.rollback_failed` | The new version failed **and** the previous one could not come back. The service may be down. |
| `deployment.pending_approval` | A deployment waits for an approval. |
| `service.down` | A container failed three checks in a row, 15 seconds apart. |
| `service.degraded` | Some [replicas](./deployments.md#replicas) are missing. The service still answers. |
| `service.recovered` | It is back, with how long it was down. |
| `job.failed`, `job.recovered` | A job or a backup failed, or works again. |
| `certificate.expiring`, `certificate.renewed` | A certificate ends in 14 days or fewer, or was renewed. |
| `proxy.drifted` | The proxy had lost its routes, and they were put back. |
| `traffic.errors`, `traffic.recovered` | 5 % of a site's requests fail over 5 minutes, or no longer do. Needs the proxy's [access log](./proxy.md#platformproxy). |
| `disk.filling` | The disk will be full within 7 days at this rate. |
| `image.outdated` | An image has an update. Needs [image updates](./servers.md#image-updates). |
| `image.vulnerable` | A critical vulnerability that an update fixes. Needs [image scanning](./security.md#image-scanning). |
| `server.unreachable`, `server.recovered` | [Another server](#a-server-that-is-gone) does not answer, or is back. |
| `server.restarted`, `server.restart_failed` | A [planned restart](./servers.md#restarting-a-server) went well, or did not happen, or left a service down. |
| `site.unreachable`, `site.recovered` | [Visitors cannot reach a site](#a-site-visitors-cannot-reach), or can again. |

Sent only if you ask for them:

| Event | When |
|---|---|
| `deployment.succeeded` | A deployment worked. |
| `disk.high`, `disk.recovered` | The disk is fuller than `disk_percent`, or no longer is. |
| `memory.low` | Memory in use passes `memory_percent`. |
| `job.missed` | A job did not run because the server was off. |
| `engine.down`, `engine.recovered` | Docker does not answer, or answers again. |
| `agent.started` | The agent started. Shows a restart of the server. |
| `dashboard.unreachable`, `dashboard.recovered` | The agent lost the dashboard for three minutes, or found it again. |

If you list `events` yourself, **only those are sent**. New events of a later version are then not added for you: *Settings, Notifications* shows the ones you miss, and **Turn them on** adds them.

A service you stopped raises nothing, and neither do the deployments of a preview. A job that keeps failing is repeated once a day.

## A server that is gone

A dead machine cannot send a message.

- **Two servers or more:** the dashboard notices after three minutes, and asks another server to tell you.
- **One server:** use a **heartbeat**. The server pings an outside service such as [healthchecks.io](https://healthchecks.io), which warns you when the pings stop.

```yaml
connections:
  heartbeat/hc: {type: heartbeat, url: https://hc-ping.com/your-uuid, every: 5m}
notifications:
  channels: [telegram/ops, heartbeat/hc]
```

If the dashboard runs on the machine that died, only the heartbeat can tell.

## A site visitors cannot reach

A container can be healthy while nobody gets the site: a wrong DNS record, a closed port, a refused certificate. The dashboard has every site visited **from outside its server**, each minute. There is nothing to set up.

- **Who visits:** another of your servers. With only one, the dashboard does. If it runs on the same machine, it cannot see a closed port.
- **What is down:** no answer, a refused certificate, or an error `5xx`. A redirect, a `401` or a `404` is an answer.
- **When you are told:** after three minutes of failures, confirmed from a second place when there is one. The message comes once, on the channels of the site's project, and again when the site is back.
- **What is left out:** previews, wildcards, and a service that is already down, which has its own alert. A site that never worked from outside raises nothing, so a private name stays quiet.

*Routes*, in the project, shows the last visit of each domain. The visits have the user agent `keelson-site-check` and are not counted in the *Traffic* page.

## In the server's file

```yaml
schema: 2
kind: server
server: node-a
connections:
  telegram/ops:  {type: telegram, chat_id: "-1001234567890"}
  webhook/pager: {type: webhook, url: https://hooks.example.com/keelson}
notifications:
  events: [deployment.failed, deployment.rolled_back, service.down, service.recovered, job.failed]
  channels: [telegram/ops, webhook/pager]
  thresholds: {disk_percent: 90, cert_warn_days: 14}
  dashboard_url: https://keelson.example.com
```

| Key | Default | Meaning |
|---|---|---|
| `channels` | none | Where to send. |
| `events` | the first list above | What to send. `[]` sends nothing. |
| `dashboard_url` | none | The address used for links. *Add links* fills it. |
| `name` | the server's name | How messages call this server. |
| `cooldown` | `5m` | The least time between two `service.down` of one service. `0s` is off. |
| `thresholds.disk_percent` | `85` | For `disk.high`. |
| `thresholds.memory_percent` | `90` | For `memory.low`. |
| `thresholds.cert_warn_days` | `14` | For `certificate.expiring`. |
| `thresholds.traffic_error_percent` | `5` | For `traffic.errors`. |
| `thresholds.traffic_min_requests` | `20` | Fewer requests than this in 5 minutes are not judged. |

A change applies without a restart.

## Another channel for one project

In the project's file:

```yaml
notifications:
  channels: [telegram/shop-alerts]
  events: [deployment.failed, service.down]
```

These replace the server's list for this project. If the channel does not work, its alerts go to the server's channels. Alerts about the machine itself always go there.

## Channel types

| Type | Fields (**bold**: secret) |
|---|---|
| `telegram` | **`token`**, `chat_id`, `thread_id` for a topic, `api_url` for your own Bot API server |
| `slack_webhook` | **`url`** |
| `slack` | **`token`**, **`signing_secret`**, `app_id` |
| `smtp` | See [Mail](#mail) |
| `webhook` | `url`, **`secret`** (optional) |
| `heartbeat` | `url`, `every` (5 minutes by default, 30 seconds at least) |

**A webhook** receives this JSON, without the empty fields:

```json
{"type": "service.down", "severity": "critical", "server": "node-a",
 "ref": {"project": "shop", "service": "web", "env": "production"},
 "time": "…", "title": "…", "message": "…", "deployment_id": "…", "version": "…"}
```

The header `X-Keelson-Event` names the event. With a secret, `X-Keelson-Signature` is `sha256=` and the HMAC-SHA256 of the body.

## Test and history

- **Send a test** in the dashboard, or `keelson-agent notify-test` on the server.
- `GET /v2/notifications/history` lists the last 200 messages:

| Status | Meaning |
|---|---|
| `delivered` | Every channel got it. |
| `partial` | Some did. |
| `failed` | None did, after three tries. |
| `no_channel` | No channel is set. |
| `dropped` | Too many waited. |
| `suppressed` | Held back on purpose, such as a restart loop. |

A message that reached nobody is sent again when a channel works, for 24 hours and three times at most.

## Good to know

- **Certificates** are checked every six hours, on the server itself. Reminders come at 7, 3, 1 and 0 days.
- **A quick restart stays quiet:** a service must fail three checks in a row, and is not watched while it deploys.
- **An event that happens while the agent is stopped is not sent.** A service that is still down is announced when the agent is back.
- **Tokens and addresses** never appear in logs or in the history.
