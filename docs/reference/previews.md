# Previews

A preview is an [environment](../concepts.md) generated for one pull request: a temporary copy of a project, named `pr-<n>`, on its own host. It is declared once, as an environment with `per: pull_request`, and created when a pull request needs it. CI builds the pull request's version, then the dashboard's GitHub webhook (see [Hosting](../hosting.md)) or any signed caller asks the agent for the environment, and removes it when the pull request is closed. The agent never talks to GitHub.

```yaml
schema: 2
project: blog
source: {repo: example/blog, branch: main}

environments:
  production: {}
  previews:
    from: production                    # the environment copied: its services, minus what could reach production
    per: pull_request                   # one environment per pull request, named pr-<n>
    ttl: 72h                            # default 168h: removed this long after its last deployment
    max: 5                              # default 5: one more removes the oldest
    routes:
      - {host: "pr-{pr}.blog.example.com", to: web}   # {pr} is the pull request number

services:
  web:
    kind: container
    image: ghcr.io/example/blog
    run: {port: 3000, health: {path: /healthz}}

routes:
  - {host: blog.example.com, to: web}
```

## The template

| Key | Default | Meaning |
|---|---|---|
| `per` | none | `pull_request`: this environment is a template that generates one environment per pull request. |
| `from` | none | The environment copied before this one's patches apply. Required with `per`. |
| `ttl` | `168h` | How long an instance lives after its last deployment. At least `1m`. |
| `max` | `5` | How many instances exist at once, from 1 to 100. |
| `routes` | none | Routes of the instance. Each host must contain `{pr}`, or every preview would answer on the same name. |
| `services` | none | Patches merged over the copied services, as in any [environment](../concepts.md). |

`ttl` and `max` only apply to a template: they are refused without `per`. A project may have several templates; a request then names the one to use.

The template itself is not an environment that runs: it holds no service of its own, appears as kind `template` in `GET /v2/projects/{project}/environments`, and its instances appear there with kind `instance`.

## What an instance is

An instance is the template's services that can run for a pull request (`container`, `static`, `files`; jobs and databases are left out), with its own hosts (`{pr}` replaced by the number). Nothing that could reach production is inherited. These keys of the copied services are dropped:

- `env`, `env_file`, `secrets`, `uses` and `self`: no variable, secret, connection or database of production;
- `run.volumes` and `run.publish`: no data and no host port;
- `before_activate`, `after_activate` and `publish`: no migration, no publication;
- `run.soak`, `run.verify`, `run.canary` and `run.analysis`: what only real visitors need.

Patch back in `services` of the template what a preview really needs, for instance an `env` of its own or a `uses` of a scratch database.

Instances are not in the project file, only their template is. They live in the agent's database, are deployed like any other environment (health gate, then the proxy switch) and are served through the [proxy](./proxy.md) like any route.

## Lifecycle

- **Create or redeploy.** `PUT /v2/projects/{project}/environments/{pr}` creates the instance of pull request `{pr}` (a number from 1 to 999999) or deploys a new version into it, which also renews its lifetime. Every service of the instance is deployed together with the same version.
- **Remove.** `DELETE /v2/projects/{project}/environments/{pr}` removes the instance completely: its containers (leftovers of an interrupted deployment included), its routes, its record and the images it pulled that nothing else keeps. It answers `204`, also when the instance does not exist.
- **Expire.** A sweeper runs every minute and removes instances past their `ttl`, instances above `max` and instances whose template was removed from the file.
- **Evict.** Creating an instance beyond `max` removes the failed ones first, then the least recently deployed (last deployment, not creation), and says so in the answer. When none can be removed because they are being deployed, the request is refused as busy.
- **A failed first deployment** removes the instance again: it never served anything. A failed redeployment keeps the old version serving.

Removals the agent decides itself are in the [audit log](./api.md) as `preview.expire`, `preview.evict` and `preview.remove`.

## API

| Route | Auth | Description |
|---|---|---|
| `GET /v2/projects/{project}/environments` | read token | The environments of a project: declared ones, templates and instances, with `domain`, `version`, `deployment_id`, `expires_at` and `state` for an instance. |
| `PUT /v2/projects/{project}/environments/{pr}` | signature | Body `{"template"?, "services": {"<service>": {"tag": "…"}}}`. `template` names the environment to generate from, and may be left out when the project has only one. Each service names exactly one of `version`, `tag`, `digest` or `sha`, and every service of the instance must be there with the same target. An empty `services` deploys what the file names. Answers `201` when the instance is created and `200` when it already existed, with the environment, `created` and the `deployments` started. |
| `DELETE /v2/projects/{project}/environments/{pr}` | signature | Removes the instance: `204`. |

Errors are the [common ones](./api.md): `404` for an unknown project, `400` for a bad number or a version that does not fit the services, `409` while a deployment of the instance runs. A deployment started this way is recorded with the trigger `preview`.

A preview's deployments do not raise `deployment.*` notifications: the pull request's status says how it went.

Every preview host gets its own certificate from the certificate authority. To cover them all with one wildcard certificate, add it to `platform.proxy.certificates` ([Reverse proxy](./proxy.md#platformproxy)) and name it in the template's routes with `tls: {certificate: <name>}`.
