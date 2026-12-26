# Scheduled jobs

Run something at fixed times: call a URL, run a command, back up a database. You need no crontab, and you get a message when it fails.

```yaml
schema: 2
project: shop
services:
  monitoring:
    kind: job
    schedule: "*/5 * * * *"
    http:
      url: http://127.0.0.1:3000/api/cron/monitoring
      bearer: {secret: CRON_SECRET}
  daily-report:
    kind: job
    schedule: "0 7 * * *"
    timezone: Europe/Berlin
    run: {image: ghcr.io/example/shop, command: [node, report.js]}
    retry: {attempts: 3, backoff: 30s}
  fix-orders:                      # no schedule: only when you press Run
    kind: job
    run: {image: ghcr.io/example/shop, command: [node, fix-orders.js]}
secrets: [CRON_SECRET]
```

## What it does

A job has exactly one of these:

| Action | What it does |
|---|---|
| `http` | Calls `url`. Any 2xx is a success, or the codes in `expect_status`. Also: `method`, `headers`, `body`, `bearer`. |
| `run` | Runs a command in a temporary container, removed afterwards. `image` is required. Also: `command`, `dir`, `env`. |
| `host` | Runs a program on the server, with no shell. Needs `platform.allow: [host_steps]`. |
| `backup` | Backs up the named [database](./databases.md) of the project. |

`bearer` takes the token from a `secret`, or from a variable of a service: `{from: web, env: CRON_SECRET}`.

## Keys

| Key | Default | Meaning |
|---|---|---|
| `schedule` | none | A cron, `@hourly`, `@daily` or `@every 15m` (30 seconds at least). |
| `timezone` | `UTC` | |
| `timeout` | `1m` | `1h` at most. |
| `retry` | none | `{attempts, backoff}`: 10 attempts at most. |
| `alert_after` | `1` | How many failures in a row before a message. |
| `realert_after` | `24h` | When to repeat it. `0s` never does. |
| `catch_up` | `false` | Run once, late, if the server was off at the time. |
| `paused` | `false` | Do not schedule it. You can still run it by hand. |
| `uses`, `secrets`, `env`, `env_file` | none | What the command receives, as for any service. |

## Good to know

- **Still running at the next time?** That run is skipped, with no alert.
- **Server off at the time?** The run is lost, unless you set `catch_up`.
- **Redirects are not followed**, so a redirect to a sign-in page counts as a failure.
- When a `host` job times out, the programs it started are stopped too.
- **When clocks change**, avoid a schedule in the hour that is skipped or repeated.
- The last 200 runs are kept, with the last 4 KB of their output.
- A job exists in every environment of the project.

## API

| Route | Auth | What it does |
|---|---|---|
| `GET /v2/services/{ref}/runs` | read | The runs, newest first: `id`, `trigger`, `status`, `detail`, `output`, `started_at`, `finished_at`. |
| `POST /v2/services/{ref}/runs` | signed | Runs it now. Optional `{"note"}`. `busy` if it is already running. |

`status` is `running`, `succeeded`, `failed`, `skipped` or `missed`. For a database, the same routes give its backups, restores and copies.
