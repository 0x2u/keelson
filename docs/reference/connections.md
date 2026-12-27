# Connections

A connection links Keelson to something outside: a Telegram bot, an S3 bucket, a registry, a mail server. Create it once and use it in several places.

Add one in *Settings, Connections*. The dashboard sends it to the servers that use it.

It has two halves:

- **What is not secret** (an address, a bucket) is in the server's file, below.
- **What is secret** (a token, a key) is set in the dashboard and never shown again.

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

Its name is `<type>/<name>`. Both halves are needed: if the secret is missing, services that use it are not deployed.

## Using a connection

List it in `uses:`. Its fields become variables, with their usual names or those you choose:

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

Notifications, registries, backup destinations and `publish` targets take one too. You cannot delete a connection that is in use.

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

GitHub and Cloudflare are used by the dashboard itself. They are never sent to a server.

The usual variables:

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

Fields of other types reach the service only if you name a variable for them.

## Routes

| Route | Auth | Description |
|---|---|---|
| `GET /v2/connections` | read | The connections of the server: non-secret fields, which secrets are set, which are missing, who uses them. |
| `PUT /v2/connections/{type}/{name}` | signed | `{"secrets": {"token": "..."}}`. Give them all the first time; later, only those that change. |
| `DELETE /v2/connections/{type}/{name}` | signed | Deletes the secret half; refused while a service uses it. |
| `GET /v2/connections/{type}/{name}/fingerprint` | read | A keyed hash of the secrets, to compare servers without revealing them. |
| `POST /v2/connections/{type}/{name}/test` | signed | Tests it. Telegram, Slack webhook and mail send a message; `s3` writes, reads and deletes a small file. Answers `ok`, or why not: `timeout`, `refused`, `rejected`, `missing` (no such bucket), `unsupported`, `other`. |
