# Connections

A connection is a named link to something outside a project: a Telegram bot, an S3 bucket, a container registry, a group of variables. It is named `<type>/<name>`, such as `telegram/ops` or `s3/backups`.

A connection has two halves:

- The **non-secret half** (a chat id, a bucket, a host) is declared in `server.yaml` under `connections:`.
- The **secret half** (a token, an access key) is written through the API or the dashboard, write-only, and stored on the server (`<data-dir>/connections`). It never appears in a file, an answer or a log.

```yaml
schema: 2
kind: server
server: node-a
connections:
  telegram/ops:    {type: telegram, chat_id: "-1001234567890"}
  s3/backups:      {type: s3, endpoint: https://s3.example.com, region: eu, bucket: backups, access_key_id: AKIA...}
  registry/ghcr:   {type: registry, host: ghcr.io, username: ci-bot}
  variables/queue: {type: variables, keys: [QUEUE_URL, QUEUE_TOKEN]}
registries: [registry/ghcr]
notifications:
  channels: [telegram/ops]
```

A connection that has secrets but no definition cannot be used. A definition whose required secrets are missing blocks the deployments of the services that use it.

## Using a connection

A service takes a connection with `uses:`. Each field of the connection becomes an environment variable, named by the type's default or by the `env` map of the use:

```yaml
schema: 2
project: shop
services:
  bot:
    kind: container
    image: ghcr.io/example/shop-bot
    uses:
      - {connection: telegram/shop-bot, env: {token: TELEGRAM_BOT_TOKEN, chat_id: TELEGRAM_CHAT_ID}}
      - {connection: variables/queue}
```

Other slots take a connection too: `notifications.channels` (server or project), `registries`, a database's backup `destinations` (an `s3` connection) and `publish` targets. Deleting the secret half of a connection is refused while something uses it. The dashboard shows who uses each one.

## Types

| Type | Scope | Slots | Fields (secret ones marked *) |
|---|---|---|---|
| `telegram` | agent | notifications, service | `token`*, `chat_id` (required), `api_url`, `thread_id` |
| `discord` | agent | service | `token`*, `application_id` (required), `public_key` |
| `slack` | agent | notifications, service | `token`*, `signing_secret`*, `app_id` |
| `slack_webhook` | agent | notifications, service | `url`* |
| `webhook` | agent | notifications, service, job_http | `url` (required), `secret`* |
| `heartbeat` | agent | notifications | `url` (required), `every` |
| `s3` | agent | backup_destination, publish, service | `endpoint`, `region`, `bucket` (required), `prefix`, `access_key_id` (required), `secret_access_key`* |
| `registry` | agent | registry, publish | `host`, `username` (required), `password`* |
| `smtp` | agent | notifications, service | `host` (required), `port`, `username`, `password`*, `from`, `to` (needed by a [notification channel](./notifications.md#mail)) |
| `postgres` | agent | service | `host`, `database`, `user` (required), `port`, `ssl_mode`, `password`* |
| `variables` | agent | service | free: `keys` (secret names) and `values` (non-secret ones) |
| `token` | agent | service, step, job_http, publish | one secret value; a use names the variable: `env: {value: NAME}` |
| `github` | dashboard | source | `account`, `token`* |
| `cloudflare` | dashboard | route_dns | `account_id`, `token`* |

`agent` connections are pushed to the agents that use them. `dashboard` connections (GitHub, Cloudflare) are used by the dashboard itself, never sent to an agent and not written in `server.yaml`. `keelson-agent capabilities` prints the same table.

Default variables when a service uses the connection:

| Type | Field to variable |
|---|---|
| `telegram` | `token` `TELEGRAM_BOT_TOKEN`, `chat_id` `TELEGRAM_CHAT_ID`, `api_url` `TELEGRAM_API_URL` |
| `discord` | `token` `DISCORD_TOKEN`, `application_id` `DISCORD_APPLICATION_ID`, `public_key` `DISCORD_PUBLIC_KEY` |
| `slack` | `token` `SLACK_BOT_TOKEN`, `signing_secret` `SLACK_SIGNING_SECRET`, `app_id` `SLACK_APP_ID` |
| `slack_webhook` | `url` `SLACK_WEBHOOK_URL` |
| `webhook` | `url` `WEBHOOK_URL`, `secret` `WEBHOOK_SECRET` |
| `s3` | `endpoint` `S3_ENDPOINT`, `region` `S3_REGION`, `bucket` `S3_BUCKET`, `prefix` `S3_PREFIX`, `access_key_id` `S3_ACCESS_KEY`, `secret_access_key` `S3_SECRET_KEY` |
| `smtp` | `host` `SMTP_HOST`, `port` `SMTP_PORT`, `username` `SMTP_USERNAME`, `password` `SMTP_PASSWORD`, `from` `SMTP_FROM` |
| `postgres` | `host` `PGHOST`, `port` `PGPORT`, `database` `PGDATABASE`, `user` `PGUSER`, `password` `PGPASSWORD`, `ssl_mode` `PGSSLMODE` |
| `variables` | every key and value under its own name |

A field with no default (the `registry` ones, `heartbeat`) is exposed only when the use names a variable for it. A `variables` connection hands over all its keys and values; `env:` can rename them.

## Routes

| Route | Auth | Description |
|---|---|---|
| `GET /v2/connections` | read | The connections of the server: non-secret fields, which secrets are set, which are missing, who uses them. |
| `PUT /v2/connections/{type}/{name}` | signed | `{"secrets": {"token": "..."}}`. The first write gives every required secret field; a later one may rotate one. Fields the type does not declare secret belong to `server.yaml` and are refused. |
| `DELETE /v2/connections/{type}/{name}` | signed | Deletes the secret half; refused while a service uses it. |
| `GET /v2/connections/{type}/{name}/fingerprint` | read | A keyed hash of the secrets, to compare servers without revealing them. |
| `POST /v2/connections/{type}/{name}/test` | signed | Probes the connection without changing its settings (a `telegram`, `slack_webhook` or `smtp` one sends a test message); answers `ok` or a class of failure: `timeout`, `refused`, `rejected`, `unsupported`, `other`. |

## In the dashboard

*Settings, Connections* is the library: a connection is created once, its secret half pushed to the servers that use it, and the fingerprints show which servers hold the same secret. See [The dashboard](../dashboard.md).
