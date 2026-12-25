# Deployments

A deployment is one attempt to put a version of a service into service. It has a version, a status, steps and a log. The new version only takes over if it is healthy: otherwise the previous one keeps serving or is restored.

## Starting one

| What starts it | Trigger recorded |
|---|---|
| A push, a tag, a pull request or a CI workflow matching the service's `on:` (see [Triggers](./configuration.md#triggers)), received by the dashboard's GitHub App | `push`, `tag`, `pull_request`, `workflow` |
| A change of the files of a `static` or `files` service in the project's `source.dir`, with `on: {watch: true}`; the actor is the directory | `watch` |
| The dashboard, the API (`POST /v2/services/{ref}/deployments`), the CLI of CI, the [GitHub Action](../github-action.md) or the [MCP server](../mcp.md) | `api`, `cli` |
| A newer image in the registry, for a service with `on.image_update`; the actor is `agent` (see [Automatic image updates](#automatic-image-updates)) | `image_update` |
| Rollback (`POST /v2/services/{ref}/rollback`) | `rollback` |
| Promotion (`POST /v2/services/{ref}/promote`) | `promotion` |
| Retry of a deployment (`POST /v2/deployments/{id}/retry`) | `retry` |

A request chooses the version: exactly one of `version`, `tag`, `digest` or `sha` (a commit of the project's repository to build and deploy). With none, the service's own: the tag of its `image` (but see [Automatic image updates](#automatic-image-updates)), or the head of the branch. It never chooses the repository, so an API caller cannot make the agent run an arbitrary image: a `source` is accepted only when it is an https archive of the repository the project's file names (`source.repo`), and it goes with the commit it holds. A digest is asked for, never written in a file. One push that touches several services starts one deployment per service, grouped by a `change_id`.

A service that is stopped (`enabled: false`) refuses a deployment.

## Statuses

| Status | Meaning |
|---|---|
| `pending` | Created, not started. `waiting_for` says what it waits for: `approval` (a manual gate) or `slot` (another deployment of the same service and environment runs). |
| `running` | In flight. |
| `succeeded` | The new version serves. |
| `failed` | It failed before what served was touched, or there was no previous version to go back to. |
| `rolled_back` | It failed, and the previous version was restored and is healthy. |
| `rollback_failed` | It failed, and the previous version could not be restored. |
| `cancelled` | Stopped on request, or rejected at its gate. |
| `blocked` | Something it needs is missing: a connection not defined or without its secret, a database that cannot give its URL. Nothing was touched. |

## Steps

A deployment records the steps it planned, reached or deliberately skipped, in this order:

| Step | What it is |
|---|---|
| `source` | Downloading the source archive of the commit (a build only). |
| `before_build` | The recipe's `before_build` steps: tests, for one. |
| `build` | Building the image, or the files of a version. |
| `scan` | Scanning the image of a container service whose [`run.vulnerabilities.block`](./security.md#refusing-vulnerable-images) refuses vulnerable ones. A refusal ends the deployment here: nothing has started. |
| `before_activate` | The recipe's `before_activate` steps: a backup, a migration. Nothing serving has been touched. |
| `activate` | Starting the new version and moving the traffic. |
| `verify` | The health gate and the soak. |
| `after_activate` | The recipe's `after_activate` steps. The previous version has not been released yet, so a failure still goes back. |
| `live` | The old version is released. |

`GET /v2/deployments/{id}` returns them with their status (`pending`, `running`, `done`, `failed`, `skipped`), times and detail. The log is a series of events with a level (`info`, `warn`, `error`) and, for the last lines of a failed container, `output`. `GET /v2/deployments/{id}/events` replays the log and follows it until the deployment is over.

### Recipe steps

`before_build`, `before_activate` and `after_activate` (and `steps` of a `files` service) hold steps with one action each. See [Steps](./configuration.md#steps) for the keys.

```yaml
schema: 2
project: shop
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    run: {port: 3000, health: {path: /api/health}}
    before_activate:
      - {name: backup, backup: db, timeout: 20m}      # fails the deployment if the backup cannot be taken and checked
      - name: migrate
        run: {command: [node, migrate.js]}
        timeout: 10m
        secrets: [DATABASE_PASSWORD]
  db:
    kind: database
    engine: postgres
    managed: true
    backups:
      schedule: "0 3 * * *"
      destinations: [{local: /var/backups/shop}]
secrets: [DATABASE_PASSWORD]
```

- **`run`** starts a throwaway container created from the image being deployed (or from `run.image`, or an image an earlier step built with `{build: Dockerfile}` and `run.use`), with the service's environment. The workspace is mounted at `/workspace`, the working directory (or `dir` under it). `command` is an argument list: no shell. The environment holds the step's `env`, the secrets it lists, `CI=true`, `HOME=/tmp` and `KEELSON_PROJECT`, `KEELSON_SERVICE`, `KEELSON_ENV`, `KEELSON_DEPLOYMENT`, `KEELSON_VERSION`, `KEELSON_STEP`. The container is capped (`memory` 2g, `cpus` 2 by default) and always removed, also after a failure or a timeout.
- **`host`** runs an argument list on the server as the agent's user, with no shell. It needs `platform.allow: [host_steps]` in `server.yaml`. It gets the same `KEELSON_*` identity variables; every other `KEELSON_*` variable of the agent is removed from its environment. It runs in its own process group: when its timeout ends or the deployment is cancelled the whole group is killed.
- **`http`** makes an HTTP call and checks the status (`expect_status`).
- **`backup`** takes the same backup as the database's schedule: the dump, a read-back, encryption, the stored copy hashed again. A failed or refused backup fails the step; a backup already running for that database makes the step fail with that reason.
- A step receives only the secrets it lists. What it prints is scrubbed of the values of the secrets it was given (6 characters or more) before the line is stored.
- Steps run in order and stop at the first failure unless the step has `continue_on_failure`. The default timeout is 10 minutes, at most 1 hour. `retry` repeats a failed step.
- A **rollback** skips `before_activate` and `after_activate` steps unless they have `on_rollback: true`, because running migrations from an older image is not what a rollback is for. A migration that fails halfway may have changed the schema, and a rollback restores the previous image, not the previous schema: the `backup` step is your protection.

## Container services

The strategy is `run.strategy`, or inferred: `switch` when a route targets the service, otherwise `replace`.

### Switch (blue/green)

Used for a routed service. In order:

1. Read the environment and fetch the image: pull the tag or digest, or build it, then [judge it](./security.md#refusing-vulnerable-images) if the service asks for that. Any failure here leaves everything untouched.
2. Run `before_activate`.
3. Start the new container under the name `<project>-<service>-<deployment id>` (`<project>-<service>-<environment>-<id>` outside production) next to the old one, its port published on a random port of `127.0.0.1`, so two versions never compete for a host port.
4. Wait until it is healthy (see [Health](#health)), while the old one keeps serving.
5. Tell Caddy to route the hosts to the new container, then record it as the serving one. Caddy applies the change gracefully, so in-flight requests finish.
6. Drain: the old container keeps running for `run.drain` (default 5s) so in-flight requests finish, while the new one is watched for `run.soak` (default 30s): see [The soak](#the-soak).
7. Run `after_activate`, then stop and remove the old container.

Any failure before step 5 removes the new container and leaves the old version serving: the deployment ends `failed`. A failure during the soak switches the traffic back (`rolled_back`).

**What a visitor sees of it.** Nothing, by design:

- No request is refused: the new container has passed its health gate before it gets one, and the old one finishes those it has.
- A page loaded just before the switch finds its scripts and styles just after. Until the old container stops, a file named after its content (`/_next/static/…`, `/_astro/…`, `/_nuxt/…`, `/assets/app-DkL3x9aB.js`) that the new version answers with a 404 is asked to the old one. Once it has stopped, a tab left open on the old version gets the new version's answer: frameworks then reload the page.
- WebSockets and event streams of the other services are not touched. Those of the service itself last until the old container stops, after the drain and the soak; the client then connects again, to the new version.

A client that sends `POST` requests over a kept-alive HTTP/1.1 connection can, rarely, meet the proxy closing it at the switch, as with any proxy; HTTP/2 and HTTP/3, which browsers use, have no such case.

Docker can give a restarted container another random host port. The agent compares the routes with what the engine reports every few seconds and pushes a correction. At startup it also removes blue/green containers that a crashed deployment left behind and resolves the interrupted deployment: `succeeded` if the traffic had already switched, `failed` otherwise.

### Replace (in place)

Used for a service with no route, or when `run.strategy: replace` is set (required for fixed host ports, `run.publish` or `run.port.host`). With `run.order: start_first` (the default without fixed ports) the new container starts beside the old one; with `stop_first` (the default with fixed ports) the old container is stopped and renamed `<name>.prev` before the new one starts under the service's name. The new one is waited on until healthy. Success removes the previous one; failure removes the new one and puts the previous one back (`rolled_back`). With `stop_first` nothing runs for a moment: when the service has a route and a fixed host port, its requests wait for the new container, 10 seconds at most, instead of failing.

If the agent dies mid-swap, the next start restores the previous container and marks the deployment `rolled_back`.

### Health

The probe is one of `path`/`http`, `tcp`, `exec`, `docker` or `none`, with `timeout` (how long the new container has to become healthy, default `90s`), `stable_after` (how long it must stay up or healthy before the traffic moves, default `10s`) and `interval` (default `1s`). Without a probe the image's `HEALTHCHECK` is used when it has one, else the container must keep running for `stable_after`. A container that exits, restarts or turns unhealthy fails at once.

Set an HTTP probe. An image `HEALTHCHECK` that hardcodes a port probes the other instance during a switch, so Docker calls a broken new container healthy; an HTTP probe asks the port the container really listens on.

### The soak

The health gate checks the new container before traffic reaches it. The soak keeps watching it after the switch, to catch a version that answers its health path and then crashes or serves 500 on real pages. For `run.soak` the new container is watched every few seconds: it is running, not restarting, not Docker-`unhealthy`; its HTTP probe path and each `verify` page answer. A request that fails is asked once more at once before it counts. If a check fails, the traffic is switched back to the previous container, the new one is removed (its last output kept in the log) and the deployment ends `rolled_back`.

```yaml
schema: 2
project: shop
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    run:
      port: 3000
      health: {path: /api/health}
      drain: 10s
      soak: 60s
      verify:
        - {path: /}                        # any 2xx
        - {path: /products/1}
        - {path: /legacy, status: 301}     # a redirect is an answer, not followed: say which one
routes:
  - {host: shop.example.com, to: web}
```

The soak sees what `127.0.0.1` sees: the service itself, not Cloudflare, the proxy or DNS, and not a bug that needs a logged-in visitor. `verify` takes at most 10 pages. `soak: 0s` turns it off; the maximum is 10 minutes. `drain`, `soak` and `canary` need the `switch` strategy. A crash of the agent during a soak leaves the new version serving and the old container, now an orphan, removed after the restart.

### Metric gates

A page that answers 200 says the service is up, not that it is right. If you run Prometheus (or Mimir, VictoriaMetrics, Thanos), `run.analysis` gives the soak the numbers that decide: each metric's query is asked every `interval` (an `analysis` setting, not a per-metric one), and a value out of bounds `failure_limit` times in a row sends the traffic back to the previous version.

```yaml
schema: 2
project: shop
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    run:
      port: 3000
      health: {path: /api/health}
      soak: 2m
      analysis:
        address: http://127.0.0.1:9090        # the default
        interval: 15s                         # how often every metric is asked; default 10s, at least 1s
        failure_limit: 3                      # bad evaluations in a row that roll back (default 3)
        no_data: pass                         # what an empty answer counts as: pass (default), fail or ignore
        metrics:
          - name: error-rate
            query: |
              sum(rate(http_requests_total{service="{{service}}",code=~"5.."}[1m]))
              / sum(rate(http_requests_total{service="{{service}}"}[1m]))
            max: 0.02                         # at most 2% of the requests
          - name: memory
            query: container_memory_working_set_bytes{name="{{container}}"}
            max: 400e6
routes:
  - {host: shop.example.com, to: web}
```

- **What it judges.** The query must answer a number (a scalar or an instant vector; every sample of a vector is judged, so `max` holds for the worst series). `max` is the highest value that is fine, `min` the lowest; set one or both. A `NaN` is no data.
- **What counts as bad.** A value outside the bounds, and a query that fails (Prometheus down, a timeout of 10s, a syntax error): a gate that cannot be asked cannot vouch for the version. No data passes by default, since a service nobody has called has no error rate; `no_data: fail` (an `analysis` setting) makes it bad, `ignore` skips the evaluation. A good evaluation resets the run.
- **Variables.** `{{service}}`, `{{container}}` (the new container's name) and `{{version}}` (the image reference being deployed) are replaced in the query, escaped for a PromQL string. Use them to tell the new version from the previous one, which still serves part of the soak.
- **What it needs.** Prometheus must be reachable from the agent. The address has no credentials: put a local proxy that adds them in front. It applies to the `switch` strategy with a soak above `0s` or a canary; with `soak: 0s` the validator warns that it never runs.

`keelson-agent config validate` checks the structure. It does not ask Prometheus: try each query in its UI first.

### Canary

A switch gives the new version every visitor at once and relies on the soak to take them back. A canary gives it a few visitors first: it receives a share, is watched, receives more, and takes everything only after the last step held. A step that fails sends every visitor back to the previous version, which never stopped.

```yaml
schema: 2
project: shop
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    run:
      port: 3000
      health: {path: /api/health}
      soak: 30s
      canary:
        steps: [10, 50]        # percent of the visitors: 10%, then 50%, then everyone
        hold: 2m               # how long each step is watched (default 1m)
      verify: [{path: /}]
routes:
  - {host: shop.example.com, to: web}
```

- **A step** tells the proxy to send `steps[i]` percent of the visitors to the new container and the rest to the previous one, then watches the new version for `hold` exactly like a soak: its container, its probe path, each `verify` page and each metric of `analysis`. Each step is judged afresh. After the last step the proxy switches to the new version alone, the drain runs, and the usual soak follows.
- **A visitor stays on one version.** The share is of visitors, not of requests. Caddy gives a browser a version the first time it comes in a step and keeps it with a cookie (`keelson_canary`), so a page and the hashed assets it points to come from the same version. A client that sends no cookie is drawn at every request.
- **Rules.** `steps` are rising percentages from 1 to 99 (100 is the end of the rollout and needs no step). The first deployment of a service has nothing to share with and goes live at once. Two copies of the service run for `steps × hold`, plus the soak: size `hold` for the memory of the server.
- **If the agent stops** mid-rollout, it comes back with the state that names the version that served and puts every visitor back on it; the new container, now an orphan, is removed.

### Replicas

`replicas: 3` runs three containers of the service on its server, and the proxy shares the visitors between them. A crash of one, or a slow request in one, no longer touches everybody, and a service that uses one core at most can use several.

```yaml
schema: 2
project: shop
environments: {production: {server: node-a}}
routes: [{host: shop.example.com, to: web}]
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

`run.balance` says who gets a visitor: `least_conn` (the replica with the fewest requests in progress, the default), `round_robin` (each in turn) or `sticky` (a visitor stays on the same replica, by a cookie named `keelson_replica`; for an application that keeps sessions in memory).

A **deployment** treats a version as a whole. The first new container must pass the health gate, then the others start and must pass it too; only then does the traffic move, to all of them at once. If one of them fails, before the switch or during the soak, the previous version keeps or takes back the traffic with all its replicas. A [canary](#canary) shares its percentage between the new replicas. For the length of the deployment both versions run: the server needs the memory for twice the replicas.

**When a replica dies or stops answering**, the proxy sends nobody to it any more: a request that could not connect is tried on another replica at once, and the agent looks at each replica every 10 seconds (the container, then the HTTP or TCP probe) and takes out one that is not running, or that failed twice in a row, until it answers again. Requests that were in progress in a container that dies are lost. The service is then `degraded`, not `down`: it raises [`service.degraded`](./notifications.md#events), and its availability counts no outage. If no replica passes its probe they all stay in, so that a health page broken everywhere does not close the service.

**Restarting** the service restarts a quarter of its replicas at a time (one at least) while the others serve, and stops at the first that does not come back. A change of `replicas` is applied by the next deployment.

What to know before raising the number:

- Every replica mounts the same `run.volumes`. An application that expects to be alone with its files (SQLite, a lock file) must keep one replica.
- Work the application starts by itself (an internal cron, a queue consumer) runs in each replica.
- `run.resources` applies to each container, not to their sum. The usage shown and recorded is the sum.
- Not with `run.publish`, the host network or `run.order: stop_first`, which need a port or a moment that several containers cannot share. A preview always runs one.
- The replicas are on one server. Keelson does not spread a service over several.

### Stopping a service

`enabled: false` stops a service without deleting it: its containers are stopped (at once when the file is applied, and again at every reconcile, so a container started by hand is stopped again within seconds), and nothing is removed. Its routes answer `503`. It is not an incident: no `service.down` is raised and it does not count as an outage. A deployment, a rollback or a build of it is refused. An action cannot start it while the file stops it: remove the key (or set `true`), then start it (`POST /v2/services/{ref}/actions` with `{"action": "start"}`; the dashboard does both).

### Adopting a running container

A container already on the server that Keelson does not manage appears under `observed` ([Servers](./servers.md)). `POST /v2/server/observed/{container}/adopt` writes a container service from its real state into a project file, in the production environment (creating the project when it does not exist). The suggestion keeps the image, the names of the variables (declared as secrets, without their values), the fixed published ports (with `strategy: replace` and `order: stop_first`, since one host port cannot be held by two containers), the volumes, the restart policy and the command. A named volume is bound by its location on the disk (`/var/lib/docker/volumes/<name>/_data`), so the service keeps its data; a project volume of the same name would be a new, empty one.

Keelson then manages the running container as it is, under its own name: nothing is stopped, recreated or renamed. The service's state names the container (and keeps its id), so its status, logs and statistics, start, stop and restart, `enabled: false` and the proxy act on it at once, and the observation disappears. Docker cannot put labels on a running container, so it is known by its name until it is replaced. Adoption records no deployment.

The service's first deployment replaces the adopted container like any version that serves: with `replace`, the container is stopped and set aside, which frees its port, and the new version starts under the service's own name (`<project>-<service>` in production); the adopted container is removed once the deployment is final, and put back running under its original name if the new version fails. With `switch`, the new version starts beside it, and the adopted container is removed once the traffic moved. Since adoption recorded no deployment, the adopted version is no target for *Roll back* after that first deployment succeeded.

If the file is written but the container cannot be taken over (it is gone, another service names it, a deployment holds the service), the answer says so: the file stays, the container keeps running and stays observed.

### Failed containers

When a new container was started and then failed (it exited, restarted in a loop, turned unhealthy, did not answer its probe), its last output is read before it is removed and stored in the log as events of level `output`: at most the last 200 lines and 32 KiB (a line is cut at 4 KiB). The output is the service's own stdout and stderr, stored as it is: the agent filters no secret from it. Reading is bounded to 10 seconds and never fails the deployment.

### Housekeeping

- **Logs.** Every container the agent creates rotates its logs: `json-file`, 10 MiB per file, 3 files. Change it with `run.log`.
- **Past logs.** The engine deletes a container's log with the container. Before it removes one (replaced by a deployment, or failed), the agent copies its log, compressed, to `<data-dir>/logs/`. A log stays for `platform.retention.logs` (30 days by default), at most 50 per service and environment, and up to 200,000 lines or 64 MiB before compression: beyond that the oldest lines go, and a line is cut at 8 KiB. The copy takes 30 seconds at most and never fails a deployment: when it cannot be made, the agent's own log says so. The logs of a preview go with it. Like the output of a failed container, a log is kept as the service wrote it: the agent filters no secret from it. The files are readable by the agent's account only.
- **Images.** After a successful deployment the agent removes the service's images beyond the last `run.keep_images` versions (3 by default, the serving one included). The engine refuses to remove an image a container uses, and the agent never forces it. A failure to prune never fails the deployment.
- **The agent's database.** The agent keeps dated copies of its database in `<data-dir>/snapshots/` and, before an upgrade changes its schema, the database as it was.

## Static and files services

A version is a directory of files under `<data-dir>/sites/<name>`; the version that serves is the target of the link `current`, and the proxy serves that link. A deployment runs `before_build`, builds the files, stores them as a new version (the globs of `from` for a `static` service, the `publish` globs for a `files` service) and flips the link; a failure leaves `current` where it was. The flip is atomic and touches nothing else: the proxy is not reloaded. The pages of the version that leaves go on finding their versioned files ([Files](./proxy.md#files-static-and-files-services)). A rollback flips the link back to the previous version, with no rebuild. `keep` (default 3) says how many versions stay. A `.git` directory at the top of the source is never published.

Files dropped into a `source.dir` by hand or by another tool (a release, a signed extension) are published with `on: {watch: true}`: see [Triggers](./configuration.md#triggers).

## Job and database services

Nothing is started or served. A deployment records that the definition is in force and gives it a version in the history: the scheduler runs a job, a database manager creates a database. See [Scheduled jobs](./jobs.md) and [Databases](./databases.md).

## Gates, concurrency and approvals

- **Manual gate.** `gate: manual` (on a service or an environment) makes a deployment wait, `pending` with `waiting_for: approval`, and raises the `deployment.pending_approval` notification. `POST /v2/deployments/{id}/approve` lets it run; `reject` cancels it. A rollback skips the gate, since it goes back to something that already passed it.
- **Several approvals.** With `gate: manual`, `approvals: 2` asks for two different people and `self_approval: false` refuses the approval of who asked for the deployment. Set on both the environment and the service, the stricter holds. The deployment starts with the last approval needed; one rejection cancels it. What the gate asked for is recorded with the deployment, so changing the file does not loosen one that waits.
  - The names are those the dashboard gives: the username of an [account](../accounts.md), `dashboard` for the owner. An API token or an assistant is nobody in particular, so the dashboard refuses its approval on such a gate; it can still reject.
  - A push names its author on GitHub, which is not an account: `self_approval: false` then stops the author only where both names are the same. Ask for two approvals to be sure that somebody else looked.
  - The agent believes the name in the signed request. Whoever holds a server's deploy secret, or may change the project's file, is above the gate.
- **One at a time.** One deployment per service and environment runs at a time. A new one waits (`waiting_for: slot`); by default a newer waiting deployment replaces an older waiting one (`concurrency.cancel_pending: true`). With `false` they queue, at most 10.
- **Cancel.** `POST /v2/deployments/{id}/cancel` stops a pending or running deployment.

## Rollback and promote

**Rollback** redeploys the most recent successful version that is not the one serving. It is a full deployment with its own record (trigger `rollback`), health gate and soak. For a container the previous image, for a static service the link, for a files service the previous set. A tag of a registry can be moved to another image: once the history shows one that did (or the service runs `tag@sha256:…`), a rollback asks for the image by the digest it ran as, so it goes back to that image and not to what the tag names now.

**Promote** (`POST /v2/services/{ref}/promote` with `{"to": "production"}`) deploys to another environment exactly what serves here, by digest or version identifier, with no rebuild. It is recorded with the trigger `promotion`.

## Automatic image updates

A container run from an image of a registry (`image`, no `build`) takes newer images by itself when its triggers say so ([`on.image_update`](./configuration.md#triggers)). It is off without it. The agent does it alone, with the dashboard down, as an ordinary deployment: the same queue, steps, health gate, canary and metric gates, automatic return to the previous version, notifications and history, and an entry in the audit log. It asks the registry of that image once a day even when [`platform.image_updates`](./servers.md#image-updates) is off.

**What is deployed.** `repository:tag@sha256:…`, for a rebuild of the same tag as for a later tag. The tag is what the policy follows, the digest is the image that ran: a rebuild is a version of its own in the history, and a rollback goes back to the image that served before it. Only tags of the same form are followed (`1.29-alpine` is followed by `1.31-alpine`, never by `1.31`). A policy starts from the tag that serves. A tag with fewer than three numbers (`7.4`) has no patch versions: its patches are new builds of it.

**The file and the policy.** The file is not rewritten. After an update to a later tag, a deployment that names no version (a redeploy after a secret changed, for instance) keeps the image that serves, as long as the file still names the tag it named then. Change the tag in the file, or name a `tag`, `version` or `digest`, and that is deployed. A deployment of the file's own tag pulls what the tag names now, as always.

**When a service is left alone.**

- It is stopped, or its container does not run.
- A deployment of it runs, waits for its turn or waits for an approval. With `gate: manual` the update waits for the approval like any deployment; the window says when the agent asks, not when an approved deployment runs. Rejecting it refuses that update.
- It was deployed by digest only (a `digest` request, a promotion) or from another repository than the file's: deploy a tag to have it follow again.
- The update failed, was rolled back, was cancelled or was rejected: that image is not tried again, a later one is. So is one the [vulnerability gate](./security.md#refusing-vulnerable-images) refused: deploy it by hand once you accepted what it found.
- The update ended before its image ran, because the image could not be fetched or checked or because a secret was missing: it is tried again a day later.
- A person went back: after a rollback, or a deployment of an earlier version, the agent takes neither the image gone back from nor anything it had already seen on offer. What is published afterwards is taken. A failed manual deployment of an image refuses it too.

**One at a time.** One update runs at a time on a server; the others wait for it, inside their windows.

**Window and age.** An update starts inside the window (it may end after). The hours are those of the clock of `timezone`, so they stay through a change of daylight saving time: a window that lies entirely in the skipped hour does not open that day. `min_age` counts from when the agent first saw the image, and is remembered across restarts. An image published again more often than `min_age` is not taken until it stops moving.

What a policy remembers is in `image-update-policy.json` in the agent's data directory. `GET /v2/system/image-updates` says for each image what each service does next and when, or why not.

## Routes

| Route | Auth | Description |
|---|---|---|
| `POST /v2/services/{ref}/deployments` | signed | Deploy a version. Body: one of `version`, `tag`, `digest`, `sha`, and optionally `branch`, `trigger`, `change_id`, `committed_at` (RFC 3339, for the [lead time of a change](./delivery.md)). |
| `GET /v2/deployments` | read | Deployments, newest first; filters `project`, `service`, `env`, `status`, `kind`, `trigger`, `change_id`, `waiting_for`, `since`. |
| `GET /v2/deployments/{id}` | read | One deployment with its steps and approval. |
| `GET /v2/deployments/{id}/events` | read | The log as server-sent events, replayed from `after` (default the first line), then followed until the end. |
| `POST /v2/deployments/{id}/cancel` | signed | Cancel. |
| `POST /v2/deployments/{id}/approve`, `.../reject` | signed | Answer a manual gate; optional `comment`. |
| `POST /v2/deployments/{id}/retry` | signed | Deploy the same version again as a new deployment. |
| `POST /v2/services/{ref}/rollback` | signed | Roll back. |
| `POST /v2/services/{ref}/promote` | signed | Promote to another environment. |
| `POST /v2/services/{ref}/actions` | signed | Start, stop or restart the running service. |

`{ref}` is `project/service@environment` written as one path segment, with the slash escaped as `%2F`. See the [API](./api.md).
