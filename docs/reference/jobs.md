# Scheduled jobs

The agent runs recurring work itself, so you need neither a CI cron workflow nor the host's crontab. A job is a service of `kind: job`. It does exactly one thing, chosen by one action key: call an HTTP endpoint, run a command in a throwaway container, run a program on the host, or back a database up.

```yaml
schema: 2
project: shop
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    run: {port: 3000, health: {path: /healthz}}
  db:
    kind: database
    engine: postgres
    managed: true
  monitoring:
    kind: job
    schedule: "*/5 * * * *"            # 5-field cron, a descriptor (@hourly, @daily...) or "@every 15m" (30s minimum)
    http:                              # call an endpoint
      url: http://127.0.0.1:3000/api/cron/monitoring
      bearer: {secret: CRON_SECRET}    # a secret of the project; or {from: web, env: CRON_SECRET}
      # method: GET, headers: {...}, body: "...", expect_status: [200, 202]   (default: any 2xx)
  daily-report:
    kind: job
    schedule: "0 7 * * *"
    timezone: Europe/Berlin            # default UTC
    http: {url: "http://127.0.0.1:3000/api/cron/daily-report", bearer: {secret: CRON_SECRET}}
    alert_after: 2
    retry: {attempts: 3, backoff: 30s}
  reindex:
    kind: job
    schedule: "@every 6h"
    run: {image: ghcr.io/example/shop, command: [node, reindex.js]}   # a throwaway container
    uses: [{database: db, env: DATABASE_URL}]
    paused: true                       # kept in the file but not scheduled; running it by hand still works
  nightly-dump:
    kind: job
    schedule: "0 3 * * *"
    backup: db                         # back a database service of the project up
  fix-orders:                          # no schedule: on demand only
    kind: job
    run: {image: ghcr.io/example/shop, command: [node, fix-orders.js]}
secrets: [CRON_SECRET]
```

## Keys

| Key | Default | Meaning |
|---|---|---|
| `schedule` | none | A cron expression, a descriptor (`@hourly`, `@daily`...) or `@every <duration>` (30 s at least). Without it the job runs on demand only. |
| `timezone` | `UTC` | The clock the schedule follows. A time that stays at 07:00 across a daylight-saving change is not specially handled inside the hour that is skipped or repeated, so avoid it. |
| `timeout` | `1m` | How long a run may take, 1 s to 1 h. |
| `alert_after` | `1` | How many failures in a row raise `job.failed`. |
| `realert_after` | `24h` | How long a failure streak that keeps going waits before the alert is repeated. `0s` never repeats. |
| `catch_up` | `false` | Run once, late, when scheduled runs were missed while the agent was down. |
| `paused` | `false` | Not scheduled. Running it by hand still works. |
| `retry` | none | `{attempts, backoff}`: repeat a failed run up to `attempts` times in all (1 to 10), waiting `backoff` between two. |
| `uses`, `secrets`, `env`, `env_file` | none | As for any service: what a command receives. |

`schedule`, `catch_up`, `paused`, `alert_after` and `realert_after` have no effect without `schedule`, and the validator warns about it. A job has no `on` triggers: it runs on its schedule or on demand.

## The action

A job sets exactly one of:

| Action | Does |
|---|---|
| `http` | Calls `url` (`http` or `https`) with `method` (`GET` by default; also `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`), `headers` and `body`. `bearer` sends an `Authorization: Bearer` token read at each run, from a project `secret` or from a variable `env` of the service `from`. The run succeeds on a status in `expect_status` (any 2xx by default). |
| `run` | A command in a throwaway container: `image` (a name with a tag, a job always names one), `command`, `dir` (inside the workspace), `env`. The container sees the service's `env`, `secrets` and `uses`, and is removed afterwards, whatever happens. |
| `host` | A program on the server, as an argument list with no shell. It needs `platform.allow: [host_steps]` in `server.yaml`, and `KEELSON_*` variables are stripped from its environment. |
| `backup` | Backs the named `database` service of the project up, as that database's own scheduled backup would ([Databases](./databases.md)). |

## How a run behaves

- Every run is recorded (status, trigger, duration, the last 4 KiB of output) and survives a restart. 200 runs are kept per job. A run interrupted by an agent crash is marked failed at the next start.
- A job still running when its next tick comes is skipped, and the skip is recorded with status `skipped`. It does not alert.
- A host job runs in its own process group. When its timeout ends the whole group gets `SIGKILL`, so a script's background children do not keep running.
- HTTP jobs do not follow redirects, so a redirect to a login page counts as a failure. Error messages and displayed targets never include the query string or a secret.
- A tick missed while the agent was down is not replayed, unless the job sets `catch_up`: it then runs once, late. The run list shows one run marked `missed` with how many and since when, and `job.missed` reports it (off by default).
- `job.failed` is sent once per failure streak when `alert_after` is reached, again at the next failed run (at least 15 minutes later) when the alert did not get through, and again every `realert_after`. `job.recovered` follows the first success. See [Notifications](./notifications.md).

## API

A job is addressed by its service reference `<project>/<service>@<environment>` (the environment is `production` when left out), written as one path segment with its slash escaped as `%2F`. A job exists in every environment that has it.

| Route | Auth | Description |
|---|---|---|
| `GET /v2/services/{ref}/runs` | read token | The runs of the job, newest first, a page at a time: `id`, `trigger` (`schedule` or `manual`), `status` (`running`, `succeeded`, `failed`, `skipped`, `missed`), `detail`, `output`, `started_at`, `finished_at`. |
| `POST /v2/services/{ref}/runs` | signature | Runs the job now, outside its schedule. Body `{"note"?}`, kept in the audit log. Answers the run; `busy` when one is already running. |

The same pair serves a database service: its runs are its backups, restores and clones. The dashboard shows the jobs of a server with their runs. The next and last run are part of the service's view (`GET /v2/services/{ref}`).

## Limits

- The output is the last 4 KiB, not a log archive.
- An event raised while the agent is not running is never raised ([Limitations](../limitations.md)).
