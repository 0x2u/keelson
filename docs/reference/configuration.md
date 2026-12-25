# Configuration

The desired state of a server is a directory of YAML files, `--config-dir` (default `/etc/keelson/config`):

```
/etc/keelson/config/
  server.yaml            what belongs to the machine
  projects.d/
    shop.yaml            one file per project
    blog.yaml
```

Every file starts with `schema: 2` and a `kind` (`server` or `project`). Unknown keys, wrong types and bad references are refused with the file and the line. A key the schema only reserves is refused too, with a message that says it is planned (see [Known limits](../limitations.md)). JSON Schemas for editors are in [`docs/json-schema`](./schemas.md). Complete valid files are in [`docs/examples`](./schemas.md).

The agent applies a change without a restart. A file that is invalid is reported and ignored: the agent keeps running the last good configuration. The dashboard and the API write files too (see [Editing](#editing-while-the-agent-runs)).

```bash
keelson-agent config validate --config-dir /etc/keelson/config --strict   # offline check, exit 1 if invalid
keelson-agent config show --config-dir /etc/keelson/config                 # what this server runs, environments applied
```

`--strict` makes warnings fail the check. `--format text|json|github` chooses how problems are printed (`github` writes workflow annotations).

## Units and names

- **Durations** are strings: `90s`, `5m`, `1h30m`, `7d` (`d` is 24 hours), or `0`.
- **Sizes** are a string (`512m`, `2gb`, `1GiB`) or a number of bytes.
- **Names** of projects, services, environments, certificates and servers match `^[a-z0-9][a-z0-9_-]{0,62}$`. A name never changes: renaming is creating.
- **Secret names** and variable names are upper case letters, digits and `_`.
- **Connection names** are `<type>/<name>`, such as `telegram/ops`.
- A key left out means its default, listed below. A section left out means every default of the section.

## The server file

`kind: server`. All keys are optional except `schema` and `kind`.

```yaml
schema: 2
kind: server
server: node-a
platform:
  proxy:
    type: caddy
    acme_email: ops@example.com
  allow: [host_steps]
connections:
  telegram/ops: {type: telegram, chat_id: "-1001234567890"}
notifications:
  events: [deployment.failed, deployment.rolled_back, service.down, service.recovered]
  channels: [telegram/ops]
```

A complete server file is [`docs/examples/server.yaml`](../examples/server.yaml).

| Key | Default | Meaning |
|---|---|---|
| `server` | the hostname | How the server is named in project files (`server:`) and in messages. |
| `labels`, `annotations` | none | Free text, never interpreted. |
| `platform.runtime` | `docker` | The kind of target the server drives. Only `docker`. |
| `platform.proxy.type` | `caddy` | The reverse proxy. Only `caddy`. |
| `platform.proxy.admin` | `http://127.0.0.1:2019` | Caddy's admin API. |
| `platform.proxy.acme_email` | none | The e-mail registered with the certificate authority. |
| `platform.proxy.tls` | public certificates | Empty, or `internal` (Caddy's own CA). |
| `platform.proxy.access_log` | none | Absolute path of Caddy's JSON access log. |
| `platform.proxy.trusted_proxies` | none | IP addresses or CIDR ranges of proxies in front of Caddy (a CDN). |
| `platform.proxy.client_ip_header` | none | The header the real client address is read from, for trusted proxies. |
| `platform.proxy.certificates` | none | Certificates served as they are: `name`, `cert_file`, `key_file` (absolute paths). A route uses one with `tls.certificate`. |
| `platform.postgres.version` | `16` | Major version of the shared PostgreSQL. |
| `platform.postgres.port` | `5442` | Its port on the server. |
| `platform.postgres.memory` | `512m` | Its memory. |
| `platform.build_limits.memory` | no ceiling | What this server accepts to build for other servers: a request above a ceiling is refused, never clamped. |
| `platform.build_limits.cpus` | `256` | CPU ceiling. |
| `platform.build_limits.timeout` | `1h` | Time ceiling (1s to 1h). |
| `platform.build_limits.max_source` | `8g` | Source archive ceiling. |
| `platform.build_limits.source_hosts` | `api.github.com`, `codeload.github.com` | Hosts a source may be downloaded from. |
| `platform.build_limits.host_network` | `false` | Whether a build may use the server's own network. |
| `platform.build_limits.keep_images` | `3` | Images kept per service (1 to 100). |
| `platform.builds.parallel` | `1` | Builds that run at once. |
| `platform.builds.queue` | `20` | Builds that may wait before one is refused. |
| `platform.labels` | none | What the server announces about itself (`arch`, `os`...). |
| `platform.allow` | none | Privileges granted to project files, a closed list: `host_steps` (a `host:` command on the server), `docker_privileged`, `docker_socket`, `docker_host_namespaces`. |
| `platform.retention.deployments` | `200` | Newest deployments kept per service. |
| `platform.retention.logs` | `30d` | How long logs stay (at least 1h): those of deployments and jobs, and the past logs of containers. |
| `platform.retention.artifacts` | `14d` | How long build artifacts stay. |
| `platform.retention.stats` | `24h` | How long resource history stays. |
| `platform.retention.build_cache` | none | A size such as `10GiB`: the engine's build cache is pruned to it after builds and daily ([Builds](./builds.md#disk-and-cache)). Without it nothing is pruned. |
| `platform.image_scan.every` | off | Looks for known vulnerabilities in the images that run on the server, and again at this interval (at least 1h; `image_scan: {}` is `24h`). Off without `image_scan`. It is also how recent what `run.vulnerabilities` judges by must be. See [Image scanning](./security.md#image-scanning). |
| `platform.image_updates.every` | off | Asks the registries of the images that run on the server whether they have an update, at this interval (at least 1h; `image_updates: {}` is `24h`). Off without `image_updates`. See [Image updates](./servers.md#image-updates). |
| `platform.backups` | none | `recipients` (age public keys) and `destinations`, for the databases whose own `backups` name none. See [Encryption](./databases.md#encryption). |
| `platform.backups.server` | off | `{schedule, timezone, keep}`: back this server itself up (its files and its secrets) to those keys and destinations. `keep` is 14. See [The server itself](./databases.md#the-server-itself). |
| `connections` | none | `<type>/<name>` to the non-secret half of a connection. See [Connections](./connections.md). |
| `registries` | none | Connections of type `registry` the agent pulls private images with. |
| `notifications` | see [Notifications](./notifications.md) | `name`, `events`, `channels` (connections), `thresholds` (`disk_percent` 85, `memory_percent` 90, `cert_warn_days` 14, `traffic_error_percent` 5, `traffic_min_requests` 20), `cooldown` (5m). |
| `observed` | none | Containers that are shown but not managed: `- {container: legacy-api}`. `adopt` turns one into a container service. |

## The project file

`kind: project`. A project needs a name and at least one service.

```yaml
schema: 2
project: blog
source: {repo: example/blog, branch: main}
services:
  web:
    kind: container
    image: ghcr.io/example/blog
    run: {port: 3000, health: {path: /healthz}}
    on: {push: {branches: [main]}}
routes:
  - {host: blog.example.com, to: web}
```

| Key | Default | Meaning |
|---|---|---|
| `project` | required | The project's name. |
| `labels`, `annotations` | none | Free text. |
| `enabled` | `true` | `false` stops every service of the project. |
| `source.provider` | `github` | Where the code comes from (the others are reserved). |
| `source.repo` | none | `owner/name` on the provider. |
| `source.branch` | none | The default branch. |
| `source.dir` | none | An absolute path to a checkout kept on the server. A source needs `repo` or `dir`. |
| `source.hosts` | none | Hosts the source lives on, shown by the dashboard. The hosts a build may download from are `build.source_hosts`. |
| `services` | required | Map of name to [service](#services). |
| `resources.volumes` | none | Named volumes of the project, `name: {}`. |
| `secrets` | none | Names of the project's secrets. Values are write-only. See [Environment variables and secrets](./environment.md). |
| `uses` | none | [Uses](#uses) every service of the project receives. |
| `routes` | none | [Routes](#routes). |
| `environments` | `production` only | [Environments](#environments). |
| `notifications.channels`, `.events` | the server's | Override the server's channels and events for this project. |

### Environments

```yaml
environments:
  production: {server: node-a}
  staging:
    server: node-b
    on: {push: {branches: [develop]}}
    routes: [{host: staging.shop.example.com, to: web}]
    services:
      web: {env: {FEATURE_FLAGS: all}}
  previews:
    from: staging
    per: pull_request
    ttl: 72h
    max: 5
    routes: [{host: "pr-{pr}.shop.example.com", to: web}]
```

| Key | Default | Meaning |
|---|---|---|
| `server` | the server that holds the file | The server the environment runs on. |
| `enabled` | `true` | `false` stops the environment. |
| `from` | none | Another environment to copy before this one's patches apply. Required with `per`. |
| `per` | none | `pull_request`: the environment is a template and one is generated per pull request. |
| `ttl` | `168h` | Life of a generated environment after its last deployment (at least 1m). |
| `max` | `5` | Generated environments at once, 1 to 100: one more removes the oldest. |
| `on` | the services' | Triggers for this environment. |
| `gate` | none | `manual`: a deployment waits for an approval. |
| `approvals` | `1` | With `gate`: how many people must approve, 1 to 10, each counted once. The higher of the environment's and the service's holds. |
| `self_approval` | `true` | With `gate`: `false` refuses the approval of who asked for the deployment, if either the environment or the service says so. |
| `routes` | the project's | **Replace** the project's routes in this environment. A route of a generated environment needs `{pr}` in its host. |
| `services` | none | Patches merged deeply over the project's services. A patch needs only the keys it changes; the merged result is checked like any service. |
| `uses`, `secrets` | none | Added to those of the services. |

### Services

Every service has `kind` and the common keys; the rest depends on the kind.

| Common key | Default | Meaning |
|---|---|---|
| `kind` | required | `container`, `static`, `files`, `job` or `database`. |
| `labels`, `annotations` | none | Free text. |
| `enabled` | `true` | `false` stops the service and keeps everything else. Its routes answer 503. |
| `server` | the environment's | In an environment's patch: places the service on another server. |
| `on` | on demand only | Triggers, see [Triggers](#triggers). |
| `uses` | none | See [Uses](#uses). |
| `secrets` | none | Names of the project's secrets this service receives. |
| `env` | none | Plain variables, `NAME: value`. |
| `env_file` | none | A `KEY=VALUE` file on the server, no interpolation. `env` wins over it. |
| `accepts` | none | Connection types the dashboard offers first. |
| `gate` | none | `manual`: a deployment waits for an approval. |
| `approvals` | `1` | With `gate`: how many people must approve, 1 to 10, each counted once. The higher of the environment's and the service's holds. |
| `self_approval` | `true` | With `gate`: `false` refuses the approval of who asked for the deployment, if either the environment or the service says so. |
| `concurrency.cancel_pending` | `true` | A newer waiting deployment replaces an older waiting one; `false` queues (at most 10). |

The variables of a service are, in this order, the last winning: `env_file`, `env`, the secrets, the variables of what it `uses`; the agent sets a few itself (the port). See [Environment variables and secrets](./environment.md).

#### Triggers

`on:` says what starts a deployment. A service without any is deployed on demand only (dashboard, API, CI).

| Key | Meaning |
|---|---|
| `push.branches` | Branches whose pushes deploy. |
| `push.paths` | Globs of changed files: a push must touch one of them (`*` within a directory, `**` across directories). |
| `tag` | A glob of tags that deploys, such as `v*`. |
| `pull_request` | `true`: a pull request creates a preview environment (container, static and files services). See [Previews](./previews.md). |
| `workflow` | The file name of a CI workflow, such as `ci.yml`: the deployment follows its success. |
| `watch` | `true`, on a `static` or `files` service of a project with `source.dir`: when the files the service publishes change in that directory and then stay as they are for 10 seconds, the agent publishes them as a new version. The directory is looked at every 10 seconds; files it does not publish, and `.git`, do not count. The service must not make its files with steps (`before_build`, a `files` service's `steps`). After a restart of the agent, the files are compared with the version that serves: only a difference is published. A publication that fails is not retried until the files change again. |
| `image_update.policy` | On a container run from an image of a registry (not `build`): the agent deploys newer images by itself. `digest`: the same tag built again. `patch`: also a later tag of the same minor version (`1.29.3` to `1.29.4`). `minor`: also of the same major (`1.29.3` to `1.31.0`). Never a later major version. See [Automatic image updates](./deployments.md#automatic-image-updates). |
| `image_update.window` | When an update may start: `days` (`mon` to `sun`; default every day), `from` and `to` (`HH:MM`, both or neither; neither is the whole day), `timezone` (IANA name; default `UTC`). `to` before `from` crosses midnight and belongs to the day it starts on. Without a window, any time. |
| `image_update.min_age` | Such as `48h`: only take an update the agent first saw at least this long ago. |

```yaml
services:
  cache:
    kind: container
    image: redis:7.4.1
    on:
      image_update:
        policy: patch
        window: {days: [sat, sun], from: "03:00", to: "05:00", timezone: Europe/Paris}
        min_age: 48h
```

#### Uses

`uses:` gives a service something outside its own definition.

```yaml
uses:
  - {database: db, env: DATABASE_URL}                       # the URL of a database service of the project
  - {connection: telegram/shop-bot, env: {token: TELEGRAM_BOT_TOKEN, chat_id: TELEGRAM_CHAT_ID}}
  - {connection: variables/queue}                           # a group of variables
```

A use names `connection:` or `database:`. For a database, `env` is the name of the variable that receives the URL. For a connection, `env` maps a field of the connection to a variable name; fields not mapped become the type's default variable, if it has one (see [Connections](./connections.md#types)). Two uses that give the same variable name are refused.

#### Steps

A recipe has steps around the build and the activation. A step has a name and exactly one action, and limits.

| Key | Default | Meaning |
|---|---|---|
| `name` | none | Unique within the list. |
| `run.image` | none | `repository:tag`, or `{build: Dockerfile}` to build one from the workspace. |
| `run.use` | none | Reuse the image an earlier step built. |
| `run.command` | the image's | An argument list: no shell (use `[sh, -c, "..."]` for one). |
| `run.dir` | workspace root | Working directory under `/workspace`. |
| `run.env` | none | Variables of the step. |
| `host` | none | An argument list run on the server. Needs `platform.allow: [host_steps]`. |
| `http.url`, `.method`, `.headers`, `.body`, `.expect_status`, `.bearer` | | An HTTP call. `bearer` is `{secret: NAME}` or `{from: <service>, env: NAME}`. |
| `backup` | none | The name of a database service of the project: takes the same backup as its schedule. |
| `timeout` | `10m` | At most 1 hour. |
| `memory`, `cpus` | `2g`, `2` | Caps of a `run` container. |
| `continue_on_failure` | `false` | Warn and go on. |
| `on_rollback` | `false` | Replay the step when the deployment is rolled back. |
| `secrets` | none | The only secrets this step receives. |
| `retry.attempts`, `.backoff` | none | Repeat a failed step: `attempts` from 1 to 10. |

Where steps go: `before_build`, `before_activate` and `after_activate` (container, static, files), `publish` (static, files), and `steps` (files: its own build). See [Deployments](./deployments.md#steps).

### Container

```yaml
services:
  web:
    kind: container
    image: ghcr.io/example/blog     # a repository: no tag, no digest
    build: {preset: node}           # or let the agent build the image from the source
    run:
      port: 3000
      health: {path: /healthz}
```

| Key | Default | Meaning |
|---|---|---|
| `image` | none | The repository, with an optional `:tag` (the tag deployed when none is asked for). A request chooses a tag or a digest, never the repository. |
| `build` | none | Build the image from the project's source: see [Builds](./builds.md). |
| `self` | `false` | Marks the dashboard itself: it replaces itself only once the new version is healthy. |
| `replicas` | `1` | How many containers run it on its server, up to 20, with the visitors shared between them: see [Replicas](./deployments.md#replicas). |
| `run.balance` | `least_conn` | With several replicas, which one gets a visitor: `least_conn`, `round_robin` or `sticky` (always the same one, by a cookie). |
| `run.strategy` | `switch` when a route targets the service, else `replace` | `switch` is blue/green behind the proxy; `replace` stops the old version and starts the new one in its place. |
| `run.order` | `start_first`, or `stop_first` with fixed host ports | For `replace`: `stop_first` never runs two instances. |
| `run.port` | none | The container port the proxy forwards to (`port: 3000`), or `{container: 3000}`, or `{host: [3000, 3001], env: PORT}` for a service on the host network that alternates between two host ports and is told which one through `env` (default `PORT`). |
| `run.publish` | none | Fixed mappings `[hostip:]hostport:containerport[/proto]`, only with `replace`. |
| `run.volumes` | none | `source:target[:ro\|rw]`; `source` is a volume declared in `resources.volumes` or an absolute path. |
| `run.network` | none | A Docker network name or `host`. |
| `run.restart` | `unless-stopped` | Docker restart policy. |
| `run.command`, `run.entrypoint` | the image's | Argument lists. |
| `run.health` | the image's HEALTHCHECK, else none | One probe: `path: /x` (HTTP shorthand), `http: {path, status, port}`, `tcp: {port}`, `exec: [cmd]`, `docker: true` or `none: true`; plus `timeout` (`90s`), `stable_after` (`10s`), `interval` (`1s`), `retries`. |
| `run.stop_timeout` | `10s` | Grace period before a container is killed. |
| `run.drain` | `5s` | How long the old version keeps running after the traffic moved (`switch` only). |
| `run.soak` | `30s` | How long the new version is watched after the traffic moved (`switch` only; `0s` turns it off, 10 minutes at most). |
| `run.canary` | none | `steps` (rising percentages from 1 to 99) and `hold` (`1m`). `switch` only. |
| `run.verify` | none | Pages requested on the new version during the soak: `{path, status}` (status 0 or absent: any 2xx). At most 10. |
| `run.analysis` | none | Prometheus queries that judge the version: `address` (`http://127.0.0.1:9090`), `metrics` (`name`, `query`, `max`, `min`), `interval` (`10s`), `failure_limit` (`3`), `no_data` (`pass`, `fail` or `ignore`; default `pass`). |
| `run.log` | `json-file`, `10m`, `3` | `driver`, `max_size`, `max_file`. |
| `run.vulnerabilities` | none | `block` (`critical` or `high`: refuse an image with a fixable vulnerability that severe), `on_error` (`fail` or `allow`; default `fail`), `ignore` (`id`, `reason`, `until` as `2027-03-01`). See [Refusing vulnerable images](./security.md#refusing-vulnerable-images). |
| `run.keep_images` | `3` | Versions kept on the server (1 to 100). |
| `run.resources` | none | `memory`, `cpus`. |
| `docker` | none | Pass-through options (a closed list): `user`, `cap_add`, `cap_drop`, `devices`, `extra_hosts`, `dns`, `sysctls`, `init`, `shm_size`, `ulimits`, `tmpfs`, `read_only`, `labels`; and `privileged`, `pid`, `ipc`, which need the matching `platform.allow`. |

`drain`, `soak` and `canary` need strategy `switch`. See [Deployments](./deployments.md).

### Static

A folder of files served by the proxy, versioned behind a `current` link.

| Key | Default | Meaning |
|---|---|---|
| `from` | none | Globs, relative to the build workspace, of the files of a version. |
| `keep` | `3` | Versions kept (the one that serves, and what a rollback goes back to). |
| `serve.index` | none | The index file. |
| `serve.not_found` | none | The file answered for a path that does not exist. |
| `serve.try_files` | none | Candidates tried in order, `{path}` being the request path. |
| `serve.immutable` | the versioned directories of Next.js, Astro and SvelteKit | Path globs that get a far-future `Cache-Control` ([more](./proxy.md#files-static-and-files-services)). |

### Files

Versioned files built by steps and published, such as a signed extension.

| Key | Default | Meaning |
|---|---|---|
| `steps` | none | The steps that build the version. |
| `publish` | none | Where the result goes. Only `target: local` is implemented: `from` (globs), and a route serves the versions. |
| `keep` | `3` | Versions kept. |

### Job

A job runs on a schedule or on demand. It has exactly one action: `run`, `host`, `http` or `backup` (same shapes as in [Steps](#steps)).

| Key | Default | Meaning |
|---|---|---|
| `schedule` | none (manual only) | A cron expression, a descriptor (`@daily`) or `@every 10m`. |
| `timezone` | UTC | An IANA zone. |
| `timeout` | `1m` | How long a run may take. |
| `alert_after` | `1` | Failures in a row that raise an alert. |
| `realert_after` | `24h` | How long a continuing failure streak waits before the alert is repeated; `0` never repeats. |
| `catch_up` | `false` | Run a missed schedule once the agent is back. |
| `paused` | `false` | Keep the definition, run nothing. |
| `retry` | none | `attempts`, `backoff`. |

See [Scheduled jobs](./jobs.md).

### Database

| Key | Default | Meaning |
|---|---|---|
| `engine` | required | `postgres`, `sqlite` or `volume`. |
| `managed` | `false` | `true` puts the database on the server's shared PostgreSQL; otherwise the keys below name an existing server. |
| `shared` | `false` | Only with `managed`: marks the database as shared. |
| `host`, `port`, `database`, `user` | port `5432` | An existing PostgreSQL server. |
| `version` | none | The PostgreSQL major version. |
| `network` | `host` | The Docker network an external database is reached on. |
| `ssl_mode` | none | The connection's SSL mode. |
| `volume`, `path` | none | A SQLite file: `path` relative inside the declared `volume`, or `path` alone, the absolute path of the file on the server. See [Databases](./databases.md#sqlite). For `volume`, `volume` alone: the declared volume whose files are saved. See [Volumes](./databases.md#volumes). |
| `backups.schedule` | none | Cron expression, as for a job. |
| `backups.timezone`, `.timeout`, `.alert_after`, `.realert_after`, `.catch_up`, `.paused` | `UTC`, `30m`, `1`, `24h`, `false`, `false` | As for a job. |
| `backups.keep` | `14` | Newest scheduled backups kept. |
| `backups.keep_days` | none | Also drop backups older than this many days. |
| `backups.keep_pre_deploy` | `5` | Pre-deployment backups kept (and as many pre-restore ones). |
| `backups.recipients` | `platform.backups.recipients` | age public keys the backups are encrypted to. |
| `backups.destinations` | `platform.backups.destinations` | `{local: /path}` or `{connection: s3/backups}`. |

### Routes

```yaml
routes:
  - {host: shop.example.com, to: web}
  - {host: www.shop.example.com, redirect: {to: "https://shop.example.com{uri}", code: 308}}
  - host: files.example.com
    to: [extension, site]            # ordered sources: the first that has the file answers
```

| Key | Meaning |
|---|---|
| `host` / `hosts` | One host, or a list. Lower case; a leading `*.` is a wildcard; a host may be routed once. |
| `to` | A service, or an ordered list of `static` and `files` services. |
| `paths` | `{path: /api, to: api}`: rules by prefix, first match wins. Refines a route that has `to`. |
| `headers` | Response headers. |
| `tls.certificate` | The name of a certificate of `platform.proxy.certificates`. |
| `redirect` | `to` and `code` (301, 302, 303, 307 or 308). |
| `upstream` | An http(s) address that is not a Keelson service. |
| `access.allow` | IP addresses or CIDR ranges allowed to reach the route. |
| `access.basic_auth` | `{realm, users: {name: SECRET}, except: [/path], forward}`: [password protection](./proxy.md#password-protection). |
| `proxy` | `{dial_timeout, read_timeout, write_timeout, flush_interval, max_body}`: [proxy tuning](./proxy.md#proxy-tuning). |

A route takes one of `to`, `redirect` or `upstream`. A route reaches services on one server only. See [Reverse proxy](./proxy.md).

## Editing while the agent runs

Edit the files by hand, or write them through the API or the dashboard. Every accepted change is validated, saved as a version in a history, and applied.

- `GET /v2/projects/{project}/config` and `GET /v2/server/config` return the file with its `hash`. `PUT` replaces it and `PATCH` edits it by operations with comments kept; both need the `base_hash` they were made on, and a mismatch is refused. A removal or a proxy change needs `force`.
- `POST .../config/validate` checks without saving. The versions of a file are listed and restored under `.../config/versions`.
- A file never holds a secret value; the API redacts whatever looks like one.
- Edits made on the server by hand are picked up and recorded as versions with the source `file`.

See the [API](./api.md) for the routes. `keelson-agent config show` prints what the files make the server run, with each environment's patches applied.
