# Previews

Each pull request gets its own copy of the site, on its own address. It is removed when the pull request is closed.

```yaml
schema: 2
project: blog
source: {repo: example/blog, branch: main}

environments:
  production: {}
  previews:
    from: production
    per: pull_request
    ttl: 72h
    max: 5
    routes:
      - {host: "pr-{pr}.blog.example.com", to: web}

services:
  web:
    kind: container
    image: ghcr.io/example/blog
    build: {preset: nextjs}
    run: {port: 3000, health: {path: /healthz}}

routes:
  - {host: blog.example.com, to: web}
```

## Set it up

1. [Connect GitHub](../hosting.md#github).
2. Add an environment like `previews` above.
3. Create a DNS record for `*.blog.example.com`.

Pull request 12 then answers on `pr-12.blog.example.com`. It works for pull requests into the project's branch. Keep one such environment per project.

| Key | Default | Meaning |
|---|---|---|
| `per` | | `pull_request`. Makes this environment a model for previews. |
| `from` | required | The environment to copy. |
| `ttl` | `168h` | A preview is removed this long after its last deployment. |
| `max` | `5` | How many at once, 100 at most. One more removes the oldest. |
| `routes` | none | Each address must contain `{pr}`. |
| `services` | none | What to change in the copied services. |

## What a preview does not get

**Nothing that could touch production is copied:**

- variables, secrets, connections, and the content of databases;
- volumes, fixed ports and `network: host`;
- steps before and after a deployment, except the migrations of [its own database](#its-own-database);
- the soak, the canary and the metric gates.

Jobs do not run in a preview.

If it needs something, add it back for previews only:

```yaml
  previews:
    from: production
    per: pull_request
    services:
      web:
        env: {API_URL: "https://staging-api.example.com"}
```

A service on the host network (`run.network: host`) gets a network of its own in a preview, so that it never shares a port with production. It listens on the first port of `run.port.host`, given in the same variable, and must accept connections on `0.0.0.0`. To keep the host network, give the previews two other ports in `run.port.host`, with `max: 1`.

## Its own database

A service that uses a [managed PostgreSQL or MySQL](./databases.md) gets a new, **empty** one in each preview. There is nothing to set up.

- It arrives in the same variable, such as `DATABASE_URL`, with its own password. It cannot open the one of production.
- The commands (`run`) of `before_activate` run on it before each deployment, so your migrations build the tables. They get no secret and no variable of production. Backups and HTTP calls are left out.
- It keeps its data from one push to the next, and is deleted with the preview. It is never backed up.
- A migration that fails, fails the preview. You see it before you merge.

To use another database, give the variable a value in the template. To have none, write `uses: []`:

```yaml
  previews:
    from: production
    per: pull_request
    services:
      web:
        uses: []
```

A database that is not managed (`host:`), SQLite files and volumes are not given to previews.

## Its own Redis

A service that [uses another container](./configuration.md#uses) of the project, such as a [Redis](./databases.md#redis), gets the address of the one of its preview, in the same variable. It starts empty, and is deleted with the preview.

A container that is not built from your code runs the image its file names, whatever the pull request.

## Good to know

- **A first deployment that fails** removes the preview. A later one that fails keeps the previous version.
- A new push updates the preview and extends its life.
- **The pull request shows its preview**, as a commit status next to the CI checks: deploying, online with a link to it, or failed. Whoever can read the repository can read the address. It follows the push that made it: a *Retry* from the dashboard does not change it, and the link stays after the preview is gone. It needs the GitHub App, or a token with *Commit statuses* set to read and write.
- Previews send no notification.
- Pull requests from forks are not built.
- Each preview gets its own certificate. To use one for all, add a wildcard certificate to [`platform.proxy`](./proxy.md#platformproxy) and name it in the routes.

## API

| Route | Auth | What it does |
|---|---|---|
| `GET /v2/projects/{project}/environments` | read | All environments, previews included. |
| `PUT /v2/projects/{project}/environments/{pr}` | signed | Creates it (`201`) or updates it (`200`). `services` names every service the template lists, all with the same version. |
| `DELETE /v2/projects/{project}/environments/{pr}` | signed | Removes it (`204`). |

The body of `PUT` is `{"template"?, "services": {"<service>": {"tag": "…"}}}`. Name every service, all with the same version. `template` is needed only if the project has several models.
