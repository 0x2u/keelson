# Deployments

A deployment puts a version of a service in place. The new version takes over only if it is healthy. Otherwise the previous one keeps serving.

To deploy from the dashboard, see [Everyday tasks](../everyday.md). This page has every setting.

## What starts one

| What | Recorded as |
|---|---|
| A push, a tag, a pull request or a CI workflow on GitHub ([triggers](./configuration.md#triggers)) | `push`, `tag`, `pull_request`, `workflow` |
| A changed file on the server, with `on: {watch: true}` | `watch` |
| The dashboard, the API, the [GitHub Action](../github-action.md) or the [MCP server](../mcp.md) | `api`, `cli` |
| A newer image, with [`on.image_update`](#automatic-image-updates) | `image_update` |
| A rollback, a promotion, a retry | `rollback`, `promotion`, `retry` |

A request names one version at most: `version`, `tag`, `digest` or `sha` (a commit). With none, the agent takes the tag in the file, or the last commit of the branch.

A request never chooses the repository or the image's name: those come from the project's file.

## Statuses

| Status | Meaning |
|---|---|
| `pending` | Waits for an approval, or for another deployment of the same service. |
| `running` | In progress. |
| `succeeded` | The new version serves. |
| `failed` | It failed before anything changed, or there was no previous version. |
| `rolled_back` | It failed, and the previous version is back and healthy. |
| `rollback_failed` | It failed, and the previous version could not come back. Look at it now. |
| `cancelled` | Stopped or refused by somebody. |
| `blocked` | A connection, a secret or a database is missing. Nothing was touched. |

## Steps

| Step | What happens |
|---|---|
| `source` | Downloads the commit. Builds only. |
| `before_build` | Your steps, such as tests. |
| `build` | Builds the image or the files. |
| `scan` | Looks for vulnerabilities, if [you ask for it](./security.md#refusing-vulnerable-images). |
| `before_activate` | Your steps, such as a backup and a migration. |
| `activate` | Starts the new version and moves the traffic. |
| `verify` | Checks it, then watches it. |
| `after_activate` | Your steps. A failure still goes back. |
| `live` | The previous version is removed. |

Nothing that serves is touched before `activate`.

### Your own steps

```yaml
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    run: {port: 3000, health: {path: /api/health}}
    before_activate:
      - {name: backup, backup: db, timeout: 20m}
      - name: migrate
        rehearse: true
        run: {command: [node, migrate.js]}
        timeout: 10m
        secrets: [DATABASE_PASSWORD]
```

| Action | What it does |
|---|---|
| `run` | A command in a temporary container, made from the image being deployed (or `run.image`). Limited to 2 GB and 2 CPUs by default. |
| `host` | A command on the server itself. Needs `platform.allow: [host_steps]`. |
| `http` | Calls a URL and checks the status. |
| `backup` | Backs up a database of the project, and checks the copy. |

- Steps run in order and stop at the first failure, unless `continue_on_failure` is set.
- A step lasts 10 minutes by default, 1 hour at most. `retry` repeats it.
- A step gets only the secrets it lists, and their values are hidden from its log.
- Commands are lists of arguments: there is no shell.
- **A rollback skips these steps**, unless they have `on_rollback: true`.

**A rollback does not undo a migration.** It restores the previous image, not the previous database. That is what the `backup` step is for.

### Trying a migration first

With `rehearse: true`, a step of `before_activate` runs twice: once on a copy of the database, then for real. A migration that fails on your data stops the deployment while the database is still as it was, and the version in service keeps running.

1. The agent copies each [managed database](./databases.md) the service uses, beside the original.
2. The steps that have the key run there. Every variable that held the address of the database, even one that comes from a secret, holds that of the copy.
3. The copy is dropped, whatever happened. Then all the steps run for real, the `backup` step included.

The log of the deployment says how long the rehearsal took, a fair idea of how long the migration will.

- New projects have it: the dashboard writes the key for the migrations it finds. For an older one, the [review](../dashboard.md#the-review-of-a-project) of the project has a button. `rehearse: false` ends the advice.
- What the command does outside the database (an email, a call to an API) happens twice.
- With no room on the disk for the copy, which takes about twice the size of the database for a moment, the deployment goes on without a rehearsal and says so.
- A rollback rehearses nothing. An external database and SQLite are not copied.
- The copy is of a moment: people keep writing to the real database, so a rehearsal cannot foresee a lock that waits for them.

All keys: [Steps](./configuration.md#steps). A `run` step finds the project's files in `/workspace`, and `KEELSON_PROJECT`, `KEELSON_SERVICE`, `KEELSON_ENV`, `KEELSON_DEPLOYMENT`, `KEELSON_VERSION` and `KEELSON_STEP` in its environment.

## Container services

A service with a route uses `switch`. Any other uses `replace`. Set `run.strategy` to choose.

### Switch: no interruption

1. The new container starts next to the old one.
2. The agent waits until it is healthy.
3. The proxy moves the traffic to it.
4. The agent keeps watching (the [soak](#the-soak)), then removes the old one.

A failure before step 3 changes nothing (`failed`). A failure after it moves the traffic back (`rolled_back`).

Visitors see nothing:

- Requests in progress finish on the old container, which stays for `run.drain` (5 seconds by default).
- A page opened just before the switch still gets its scripts and styles from the old version while that one runs.
- WebSockets of this service close when the old container stops, and the browser connects again.

A client that sends many `POST` requests over one HTTP/1.1 connection can, rarely, see it close at the switch. Browsers use HTTP/2 or 3 and are not affected.

### Replace: same place

For a service with no route, or with fixed ports on the server.

- **`run.order: start_first`** starts the new container, then removes the old one. This is the default without fixed ports.
- **`stop_first`** stops the old one first, because two containers cannot hold the same port. Nothing runs for a moment. Requests that come through the proxy wait, 10 seconds at most.

If the new container fails, the old one is put back.

### Health

**Always set an HTTP check:** `health: {path: /healthz}`. The page must answer 2xx or 3xx within `timeout`.

| Key | Default | Meaning |
|---|---|---|
| `path`, `http`, `tcp`, `exec`, `docker` or `none` | the image's own check | What to ask. |
| `timeout` | `90s` | How long the container has to become healthy. |
| `stable_after` | `10s` | How long it must stay healthy before the traffic moves. |
| `interval` | `1s` | Time between two checks. |

With no check at all, the container only has to keep running for `stable_after`. One that stops, restarts or becomes unhealthy fails at once.

An image's own `HEALTHCHECK` with a fixed port can check the wrong container during a switch. An HTTP check cannot.

### The soak

Some versions start well, then break on real pages. After the switch, the agent keeps checking the container, its health path and the pages in `verify`. If one fails twice, the traffic goes back.

```yaml
run:
  port: 3000
  health: {path: /api/health}
  drain: 10s
  soak: 60s                          # 30s by default, 10m at most, 0s to turn off
  verify:                            # 10 pages at most
    - {path: /}                      # any 2xx or 3xx
    - {path: /legacy, status: 301}   # a redirect must be named
```

It asks the service directly, so it does not see a problem with DNS or a CDN.

**Your visitors count too.** With the proxy's [access log](./proxy.md#platformproxy), the agent also reads what they are answered, in the soak and at each step of a canary. The traffic goes back when all of this is true, with nothing to set:

- at least 5 requests got a server error (`5xx`) since they go to the new version;
- they are 10 % of the requests or more;
- it is at least twice the share of the hour before, so a site that always had some errors can still be deployed.

A quiet site needs a longer `soak` to see enough requests. A rollback you ask for is never undone this way.

`drain`, `soak` and `canary` need the `switch` strategy.

### Canary

Give the new version a few visitors first.

```yaml
run:
  canary:
    steps: [10, 50]     # 10 % of visitors, then 50 %, then everyone
    hold: 2m            # how long each step is watched (1m by default)
```

- Each step is watched like the soak. If one fails, everyone goes back to the previous version. The errors are counted over all the visitors, so a small first step only sees a version that fails often.
- A visitor keeps the same version during a step, with a cookie (`keelson_canary`).
- The first deployment of a service has no canary.
- Two copies run for the whole time: the server needs the memory for both.

### Metric gates

If you run Prometheus, let your own numbers decide. They are checked during the soak and the canary.

```yaml
run:
  soak: 2m
  analysis:
    address: http://127.0.0.1:9090     # the default
    interval: 15s                      # 10s by default
    failure_limit: 3                   # bad answers in a row before going back
    no_data: pass                      # or fail, or ignore
    metrics:
      - name: error-rate
        query: |
          sum(rate(http_requests_total{service="{{service}}",code=~"5.."}[1m]))
          / sum(rate(http_requests_total{service="{{service}}"}[1m]))
        max: 0.02                      # 2 % at most
      - name: memory
        query: container_memory_working_set_bytes{name="{{container}}"}
        max: 400e6
```

- Set `max`, `min` or both. With several results, all must fit.
- `{{service}}`, `{{container}}` and `{{version}}` are replaced in the query.
- A query that fails counts as bad. No data counts as good, unless you set `no_data: fail`.
- Mimir, VictoriaMetrics and Thanos work too. The address takes no password.
- `config validate` checks the file, not the queries. Try them in Prometheus first.

### Replicas

`replicas: 3` runs three containers of the service on the same server, and shares the visitors between them. If one crashes, the others serve.

```yaml
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    replicas: 3
    run:
      port: 3000
      balance: least_conn
      health: {path: /healthz}
```

| `run.balance` | Who gets the next visitor |
|---|---|
| `least_conn` | The least busy one. The default. |
| `round_robin` | Each in turn. |
| `sticky` | The same one as before, with a cookie. For applications that keep sessions in memory. |

- **Deploying:** all the new ones must be healthy before the traffic moves. If one fails, the previous version stays, whole. Both versions run meanwhile, so plan twice the memory.
- **When one dies:** the proxy stops using it at once and the service becomes `degraded`, not `down`. It comes back when it answers again. Requests it was handling are lost.
- **Restarting:** a quarter at a time, one at least.
- **Changing the number** takes effect at the next deployment.

Before you raise it:

- **All replicas share the same volumes.** Keep one with SQLite or a lock file.
- Work that the application starts itself, such as an internal cron, runs in each one.
- `run.resources` applies to each container.
- It does not work with `run.publish`, the host network or `stop_first`. A preview always runs one.

### A network of its own

With `network: private` in the project file, the containers of the project are on a Docker network that no other project is on. Someone who takes over one project cannot reach the containers of the others.

- **Projects created in the dashboard have it.** An older project keeps the network every container of the server shares, until you say otherwise: the *Review* of its *Configuration* tab has the button. Nothing restarts. Each service moves at its next deployment.
- The network is named `keelson-net-<project>`. All the environments of the project share it, with its steps and its jobs.
- Routes work as before, and so do the [managed databases](./databases.md).
- `run.network` on a service wins over it.
- `network: shared` keeps the shared network and ends the warning. Use it when a container of another project must reach this one by its address.
- A service that reaches a program of the server itself now comes from another address range. If that program or a firewall only lets `172.17.0.0/16` in, let the new range in first: `docker network inspect keelson-net-<project>` gives it.
- Docker has room for about 30 networks. Past that, the deployment stops before it changes anything and says what to do.
- Deleting the project removes its network.

### Stopping a service

`enabled: false` stops it and keeps everything: settings, data and history. Its address answers `503`. It is not an incident, so no alert is sent, and it cannot be deployed until you start it again.

### Adopting a running container

Already have a container on the server? Adopt it from the server's *Observed* page.

- **Nothing stops.** The container keeps running under its own name. Keelson writes a service for it, with its image, ports, volumes and command.
- Its variables are listed as secrets, **without their values**: set them before the first deployment.
- A named volume is kept by its place on the disk, so no data is lost.
- The first deployment replaces it. If it fails, the adopted container comes back.
- You cannot roll back to the adopted version once that first deployment has succeeded.

### When a container fails

Its last output (200 lines, 32 KB) is kept in the deployment's log, as it was written. The agent hides no secret in it.

### What is kept

| What | How long |
|---|---|
| Log of a running container | 3 files of 10 MB. Change it with `run.log`. |
| Logs of past containers | 30 days (`platform.retention.logs`), 50 per service, 64 MB each. Kept as written. |
| Images | The last 3 (`run.keep_images`). An image in use, or one that Keelson did not deploy, is never removed. |

## Static and files services

A version is a folder on the server, and the proxy serves the current one. A deployment prepares a new folder, then switches in one step. If anything fails, the old one stays.

- A rollback switches back at once, with no build. The last 3 versions are kept (`keep`).
- Open pages keep finding the files of the [previous versions](./proxy.md#files-static-and-files-services).
- With `on: {watch: true}`, files changed by hand in `source.dir` are published by themselves.
- A `.git` folder is never published.

## Jobs and databases

A deployment only records that their settings apply. Nothing is started, but a managed database that does not exist yet is created. A service that uses one does the same: you need no order. See [Jobs](./jobs.md) and [Databases](./databases.md).

## Gates, concurrency and approvals

**Ask for an approval** with `gate: manual`, on a service or an environment. The deployment waits, and you get a message.

```yaml
environments:
  production: {gate: manual, approvals: 2, self_approval: false}
```

- `approvals: 2` needs two different people. `self_approval: false` refuses the person who asked.
- If both the environment and the service set them, the stricter wins.
- One refusal cancels the deployment. A rollback never waits.
- An API token or an assistant cannot approve when several people are needed. It can refuse.
- A push is signed with a GitHub name, which may differ from the account's name. Ask for two approvals to be sure that somebody else looked.
- Whoever holds the server's deploy secret, or can edit the project's file, is above this rule.

**One at a time.** Each service and environment runs one deployment. A newer one replaces the one that waits. With `concurrency.cancel_pending: false` they queue, 10 at most.

## Rollback and promote

**Rollback** deploys the last version that worked before this one, with the same checks. If a registry tag was moved since, it uses the exact image that ran.

**Promote** sends what serves here to another environment. It is the same image: nothing is built again.

## Automatic image updates

A service that runs a public image, such as a database tool, can update itself. Turn it on with [`on.image_update`](./configuration.md#triggers).

It is a normal deployment: health check, rollback, notification, history. The agent looks once a day, even when the dashboard is off.

**What it takes.** A rebuild of the same tag, or a later tag of the same form: `1.29-alpine` can go to `1.31-alpine`, never to `1.31`. The project's file is not changed.

**When it leaves the service alone:**

| Situation | Then |
|---|---|
| The service is stopped, or a deployment is running or waiting | It waits. |
| The update failed, was cancelled or refused | That image is not tried again. A later one is. |
| You rolled back | It does not take again what you left, nor what was already offered. |
| The image could not be fetched, or a secret was missing | It tries again a day later. |
| The service was deployed by digest, or from another repository | Deploy a tag to have it follow again. |

- **Window:** an update starts inside it, and may end after. Hours follow `timezone`.
- **`min_age`** counts from the moment the agent first saw the image.
- One update runs at a time on a server.

`GET /v2/system/image-updates` says what comes next for each service, or why nothing does.

## If the agent stops in the middle

It finishes or undoes the deployment when it starts again. If the traffic had moved, the new version stays. If not, the previous one stays. A canary goes back to the previous version.

## Routes

| Route | Auth | What it does |
|---|---|---|
| `POST /v2/services/{ref}/deployments` | signed | Deploys. Body: one of `version`, `tag`, `digest`, `sha`. Optional: `branch`, `trigger`, `change_id`, `committed_at`. |
| `GET /v2/deployments` | read | Lists them, newest first. Filters: `project`, `service`, `env`, `status`, `kind`, `trigger`, `change_id`, `waiting_for`, `since`. |
| `GET /v2/deployments/{id}` | read | One, with its steps. |
| `GET /v2/deployments/{id}/events` | read | Its log, live until the end. |
| `POST /v2/deployments/{id}/cancel` | signed | Stops it. |
| `POST /v2/deployments/{id}/approve`, `.../reject` | signed | Answers a gate. Optional `comment`. |
| `POST /v2/deployments/{id}/retry` | signed | Deploys the same version again. |
| `POST /v2/services/{ref}/rollback` | signed | Rolls back. |
| `POST /v2/services/{ref}/promote` | signed | Body: `{"to": "production"}`. |
| `POST /v2/services/{ref}/actions` | signed | Starts, stops or restarts: `{"action": "start"}`. |
| `POST /v2/server/observed/{container}/adopt` | signed | Adopts a container. |

`{ref}` is `project/service@environment`, with the slash written `%2F`. See the [API](./api.md).
