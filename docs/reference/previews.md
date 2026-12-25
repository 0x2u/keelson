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

- variables, secrets, connections, databases;
- volumes and fixed ports;
- steps before and after a deployment;
- the soak, the canary and the metric gates.

Jobs and databases do not run in a preview.

If it needs something, add it back for previews only:

```yaml
  previews:
    from: production
    per: pull_request
    services:
      web:
        env: {API_URL: "https://staging-api.example.com"}
```

## Good to know

- **A first deployment that fails** removes the preview. A later one that fails keeps the previous version.
- A new push updates the preview and extends its life.
- Previews send no notification: the pull request shows the result.
- Pull requests from forks are not built.
- Each preview gets its own certificate. To use one for all, add a wildcard certificate to [`platform.proxy`](./proxy.md#platformproxy) and name it in the routes.

## API

| Route | Auth | What it does |
|---|---|---|
| `GET /v2/projects/{project}/environments` | read | All environments, previews included. |
| `PUT /v2/projects/{project}/environments/{pr}` | signed | Creates it (`201`) or updates it (`200`). |
| `DELETE /v2/projects/{project}/environments/{pr}` | signed | Removes it (`204`). |

The body of `PUT` is `{"template"?, "services": {"<service>": {"tag": "…"}}}`. Name every service, all with the same version. `template` is needed only if the project has several models.
