# Builds

A container service is built by the agent that runs it, or by another server or a connected computer with enough memory. Nothing builds unless the service has a `build:` block. A service without a Dockerfile can use a [preset](#build-presets). Images are never pushed to a registry: they are tagged `<image>:<commit sha>` locally and, when built elsewhere, copied to the server that runs them.

A `static` or `files` service does not use `build:`: it makes its files with [steps](./deployments.md) (`before_build`, and the steps of `files`), and publishes them.

## The `build` block

```yaml
schema: 2
project: shop
source: {repo: example/shop, branch: main}
services:
  web:
    kind: container
    image: ghcr.io/example/shop          # the repository the build is tagged as; the tag is the commit sha
    build:
      dockerfile: Dockerfile             # relative to context (default Dockerfile)
      context: .                         # a subdirectory of the repository (default .)
      target: runner                     # optional multi-stage target
      args: {NODE_ENV: production}       # build arguments: NOT secret
      timeout: 15m                       # default 15m, at most 1h; covers the download too
      memory: 2g                         # memory of the build's containers (default 2g)
      cpus: 2                            # CPU cap of the build's containers, in cores (default 2)
      max_source: 512m                   # a larger source archive is refused (default 512m)
      source_hosts: [api.github.com, codeload.github.com]   # where an archive may come from (default these two)
    run: {port: 3000, health: {path: /healthz}}
    on: {push: {branches: [main]}}
routes:
  - {host: shop.example.com, to: web}
```

| Key | Default | Meaning |
|---|---|---|
| `preset` | none | `nextjs`, `node`, `vite` or `static`: the agent writes the Dockerfile. An alternative to `dockerfile`, see [Build presets](#build-presets). |
| `dockerfile` | `Dockerfile` | The Dockerfile, a path inside `context`. Refused with a preset. |
| `context` | `.` | A subdirectory of the repository, sent to Docker as the build context. Neither `dockerfile` nor `context` may be absolute or contain `..`. |
| `target` | none | A multi-stage target. |
| `args` | none | Build arguments, plain values. They stay visible in the image history: never put a secret there. |
| `timeout` | `15m` | At most `1h`. Covers the source download too. |
| `memory` | `2g` | The memory cap of the build's containers. Size it from a measurement. |
| `cpus` | `2` | The CPU cap, in cores. |
| `max_source` | `512m` | The largest accepted source archive; its files may not add up to more than 8 times that. |
| `network` | the engine's bridge | The network the build's containers run on: `host` (the server's own network), or the name of a user-defined Docker network. `host` is for a build that must reach something only the server sees, such as a PostgreSQL on `127.0.0.1`; the Dockerfile's code then sees every port the server listens on, so use it only for a repository you trust to that level. |
| `platform` | the engine's own | `linux/amd64` or `linux/arm64`, for a build machine of another architecture than the server that runs the image. Built with the `docker` command (BuildKit, `docker build --platform`), which must be in the agent's `PATH`; BuildKit does not take `memory` and `cpus`, so the limits of the machine's Docker apply. |
| `database` | `false` | Lets the build use the service's managed database ([Databases](./databases.md)): its URL is also passed as a build argument and the build runs on a network that reaches it. Until the service has had a successful deployment, the build also gets `KEELSON_BUILD_DATABASE=1`, which tells a Dockerfile that the database is new and empty so it may create tables; after the first success the argument is gone, and migrations belong to a `before_activate` step, which runs after the backup. |
| `source_hosts` | `api.github.com`, `codeload.github.com` | The hosts a source archive may be downloaded from (exact host names). |
| `on` | the server that runs the service | The server that builds, when it is not the one that runs the service. An input, not a placement. See [Build machines](#build-machines). |
| `install`, `build_command`, `start`, `output_dir`, `node`, `spa`, `standalone` | see presets | Tuning of a preset. Refused without `preset`. |

## Where the source comes from

A build reads its source from one of two places:

- **A checkout on the server.** `source.dir` in the project file is an absolute path to a checkout kept on the server. A deployment of a commit (`sha` in the [deploy request](./deployments.md)) is built from that directory.
- **A downloaded archive.** When a deployment brings the URL and a short-lived token of an archive (`source` in the deploy request, `https` only, an archive of the project's own `source.repo` and of the commit it names, or the agent refuses it), the agent downloads it itself (the agent needs no `git`). Only `https`, and only from a host listed in `source_hosts`; a redirect is followed only to those hosts, never to `http`, and the `Authorization` header is dropped as soon as the host changes. The archive must be a gzip tar with GitHub's layout (everything under one top-level directory, which is stripped). The agent refuses an absolute path, a `..`, a link that points outside the context, an entry below a symlink, device files and pipes. The token is held in memory for the download and nowhere else: not logged, not stored, not in an event, an error or the audit log.

### A public repository, with no GitHub connection

A public GitHub repository is built without any credential. The dashboard marks such a source with `public: true` and no token (`source` in the deploy request), and its URL is the archive on `codeload.github.com` (`https://codeload.github.com/<owner>/<repo>/tar.gz/<sha>`), which does not count against GitHub's anonymous API quota. The agent decides on three rules, before anything is downloaded:

- A source has **either** a token **or** `public: true`, never both and never neither. A source with no token that is not marked public is refused, and so is a public source that carries a token.
- A public source is accepted for **`codeload.github.com` only**, and only when that host is also in `source_hosts`. Any other host, including `api.github.com` and a host of your own, needs a token.
- A public source sends no `Authorization` header at all, and a redirect is followed only between public code hosts (`codeload.github.com`). The usual limits apply: `max_source`, the unpacked size, the build `timeout`, the checks of the archive's entries.

A private repository (or a commit that does not exist) answers `404`; the deployment then fails saying that the repository may be private and that a private repository needs a GitHub connection. The token rules above are unchanged for every source that has one: it is held in memory for the one download and never logged, stored or recorded.

In the dashboard, *New project > From a repository* accepts `owner/repo` or a github.com address (with a branch, tag or commit) and reads a public repository with no connection, spending as few of GitHub's 60 anonymous requests an hour as it can (the repository, the file list, and the manifests from `raw.githubusercontent.com`). The project file it proposes has `source: {repo, branch}` and **no `on:` trigger**: nothing tells the dashboard about a push, so the services are deployed on demand, from the service page (**Deploy latest of <branch>**, which reads the head of the branch and deploys that commit). Connecting GitHub in *Settings > Integrations* and giving a service a push trigger in its pipeline makes every push deploy, without recreating the project.

The `source` block (`provider`, `repo`, `branch`, `dir`, `hosts`) describes the repository. The agent only checks its shape; the dashboard reads it to deploy a push or a pull request, and the [`on:` triggers](./deployments.md) of the service say what starts a deployment.

## What a build does

- One deployment covers both phases. Its events log the source, `building`, the build output and the usual deploy events (health gate, switch, rollback). The output is bounded: the first 2000 lines (256 KiB) as they come, then only the last 2000 after a notice of how many were omitted, so a build that fails late still ends with its reason.
- A failed build (a refused archive, a timeout, an unreachable source) fails the deployment with that reason, deploys nothing and leaves the serving version untouched.
- The image exists locally, so the deployment does not pull. A rollback to a version built here works for as long as its image is kept (`run.keep_images`, 3 by default); if it is gone, the rollback fails with that explanation.
- Builds go through the Docker engine's API, with the engine's own builder (not BuildKit): `RUN --mount` and `# syntax=` are not available, and base images are pulled anonymously unless the server has a [registry](./connections.md) for them. The agent needs no Docker CLI, except for `platform`.
- The build's containers are not privileged, see no host path and no Docker socket, and run on the default bridge network unless `network` says otherwise. `memory` and `cpus` cap them. A step that runs past `timeout` is abandoned and the engine removes its containers.
- A build runs the repository's Dockerfile on this server: enable it only for repositories you trust to the level of the server's Docker engine. Fork pull requests never build.
- Disk: see [Disk and cache](#disk-and-cache).
- A [preview](./previews.md) inherits the service's `build:` block and is built the same way.

### Disk and cache

Builds take room in two places, and Keelson bounds each:

- **Images.** With the engine's own builder the layer cache is made of images. A deployment removes the service's old tagged images (`run.keep_images`). Of the untagged images of a multi-stage build, those of each service's latest build stay (its cache) and earlier ones are removed.
- **BuildKit's cache**, what `docker system df` calls *Build Cache*: builds with `platform:` and builds made by hand. Nothing removes it unless you set a limit in the server file:

  ```yaml
  platform:
    retention: {build_cache: 10GiB}
  ```

  The agent then prunes it, least recently used first, after builds and once a day, never while a build of its own runs. Each prune that frees something is in the audit log (`system.prune_build_cache`). Without the key nothing is pruned.

*Clean up*, under the server's *System* tab in *Docker disk usage*, removes on demand what is left over: all build cache not in use, and the images Keelson built that nothing needs (those of a service that is gone or no longer built here, for example). It shows what will go before asking to confirm. An image is offered only if Keelson built it, no container was made from it, it is over an hour old and no service keeps it to run or roll back to. Pulled images, images built or tagged by hand and volumes are never touched. Images built before the agent labelled what it builds are recognised only for services that still build. A clean up is refused while a build runs.

### Steps around the build

A service may declare `before_build`, `before_activate`, `after_activate` and `publish` steps: a command in a throwaway container (`run`), a command on the host (`host`, with `platform.allow: [host_steps]`), an HTTP call (`http`) or a database backup (`backup`). They are described with [deployments](./deployments.md).

## The build queue

`platform.builds` in `server.yaml` sizes the build queue of the server:

```yaml
schema: 2
kind: server
server: node-a
platform:
  builds: {parallel: 1, queue: 20}
  build_limits: {memory: 6g, cpus: 4, timeout: 30m, max_source: 1g, host_network: false, keep_images: 5}
```

| Key | Default | Meaning |
|---|---|---|
| `builds.parallel` | `1` | How many builds run at once (at least 1). |
| `builds.queue` | `20` | How many builds may wait. One more is refused as `busy`; the next push retries. |

The queue is shared by the deployments that build and by the build steps that make an image. `GET /v2/system` reports `build`: `parallel`, `queue_capacity`, `running`, `queued` and `limits`.

## Build machines

A server can build for another. A small server may not have the memory to build (a Next.js build can peak above 2.5 GiB), and a connected computer can be a build machine with no open port.

- **`build.on: <server>`** on a service names the server that builds its commits. The service keeps its `build:` block and runs where its environment is. When the dashboard deploys a commit of it (a button, the API, the GitHub webhook, the MCP) it does not send the commit to the server that runs the service: it starts a build-only deployment on the builder (which holds the same project file, and runs the service as *build-only*), follows it, moves the image from the agent that built it to the agent that runs it through `POST /v2/artifacts/export` and `PUT /v2/artifacts/import` (signed, streamed, never held in memory, up to 8 GiB; the dashboard carries it between the two), and then asks the serving agent to deploy that image as a `version`, which is on its engine already. The importer checks the archive against its SHA-256, reads its manifest, and records the version; a version that already exists with the same digest is not imported again. Both servers need a deploy secret in the dashboard. Until the image has crossed, the serving server has no deployment of the commit and keeps serving what it served; a failed or cancelled build leaves it untouched. See [The dashboard](../dashboard.md) and [`/api/v1/handoffs`](./api.md#the-dashboards-operator-api).
- **A connected computer** becomes a build machine with `keelson-agent connect <connection string>`: it opens one outbound connection to the dashboard, serves the dashboard's requests over it and opens no port. See [The agent](./agent.md).
- **`platform.build_limits`** are the ceilings of the builds a server accepts for other servers (`build.on` naming it): memory, CPUs, timeout, source size, source hosts, host network, and how many built images it keeps (`keep_images`). A build above a ceiling is refused before anything is downloaded, with the ceiling named; it is never reduced to fit. A build of a service that runs on the same server is not checked ([Limitations](../limitations.md)).

| Key | Default | Meaning |
|---|---|---|
| `memory` | none | Ceiling of a build's `memory`. |
| `cpus` | `256` | Ceiling of its CPUs. |
| `timeout` | `1h` | Ceiling of its timeout (at most `1h`). |
| `max_source` | `8g` | Ceiling of the source archive size. |
| `source_hosts` | `api.github.com`, `codeload.github.com` | The hosts a source may come from. |
| `host_network` | `false` | Allow `network: host` in a build made for another server. |
| `keep_images` | `3` | How many built images of a service the server keeps (1 to 100). The pruning of a service's own images follows its `run.keep_images`. |

`GET /v2/system` carries the ceilings as `build.limits` (`memory_bytes` 0 means none), which is how the dashboard knows a server can build and how big.

A build that queries a database on another server needs its own route to it: only the image crosses between the servers.

## Build presets

With `build.preset` the agent writes the Dockerfile itself, so a repository does not need one. You choose the preset (the dashboard shows them as cards); nothing is detected from the repository. A preset replaces `dockerfile:` and `target:`, which are refused next to it.

```yaml
schema: 2
project: blog
services:
  web:
    kind: container
    image: ghcr.io/example/blog
    build:
      preset: nextjs                              # nextjs | node | vite | static
      install: pnpm install --frozen-lockfile     # default by lockfile, below
      build_command: pnpm run build               # default: <package manager> run build
      start: node server.js                       # nextjs and node only
      node: "22"                                  # Node.js major version (default 22, 18 or later)
      standalone: true                            # nextjs only (default false)
    run: {port: 3000, health: {path: /}}
routes:
  - {host: blog.example.com, to: web}
```

| Key | Presets | Default |
|---|---|---|
| `install` | all | by lockfile: `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile`, `npm ci`, or `npm install` without a lockfile |
| `build_command` | all | `<package manager> run build` |
| `start` | `nextjs`, `node` | `next start -p "$PORT"` through the package manager, or `<package manager> start` |
| `output_dir` | `vite`, `static` | `dist` |
| `node` | all | `22` (18 or later) |
| `spa` | `vite`, `static` | `true` |
| `standalone` | `nextjs` | `false` |

| Preset | Builds | Runs |
|---|---|---|
| `nextjs` | `next build` with `node:<version>-alpine` | `next start` as the `node` user. With `standalone: true` the image holds only `.next/standalone`, `.next/static` and `public` and runs `node server.js` (`next.config` needs `output: "standalone"`; the build fails with that message when it is missing). The standalone image is several times smaller. |
| `node` | the `build` script if `package.json` has one | `<package manager> start` as the `node` user |
| `vite` | `<package manager> run build` with Node.js | the built `output_dir` served by nginx as the `nginx` user |
| `static` | nothing, or `build_command` with Node.js when you give one | `output_dir` served by nginx as the `nginx` user; `.` serves the whole repository |

- The package manager comes from the lockfile at the root of the build context: `pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`, or none. `pnpm` and `yarn` run through Corepack, which honors the `packageManager` field of `package.json`. `package.json` is required (except for `static` without a build). The manifests and lockfile are copied before the sources, so the install layer is reused while they do not change.
- The port is the service's `run.port` (or, without one, 3000 for `nextjs` and `node`, 8080 for `vite` and `static`): the image sets `PORT` to it and exposes it. nginx runs as a regular user, so `vite` and `static` need a port of 1024 or more.
- The image has a `HEALTHCHECK`, is multi-stage and does not run as root, uses `tini` as init for the Node.js images and sets `STOPSIGNAL`. nginx serves with the agent's own configuration: dotfiles are never served, `/assets/` of `vite` is cached for a year, `spa: true` answers unknown paths with `/index.html`, `spa: false` with 404.
- `install`, `build_command` and `start` run through `sh -c`, one line, at most 1024 bytes, no control characters; they reach the Dockerfile in its JSON (exec) form, so no value can end an instruction or start another. `output_dir` is a relative path of letters, digits and `. _ / -`, `node` a major version.
- Build arguments (`args:`) are declared as `ARG` in the build stage, so `NEXT_PUBLIC_*` values reach `next build`. They stay out of the runtime stage.
- The Dockerfile is `.keelson.Dockerfile`, added to the build context next to a `.dockerignore` (`.git`, `.next`, `node_modules`) when the repository has none. A repository that already has a file of that name is refused: a repository file is never overwritten.
- The build needs the network: the engine pulls `node:<version>-alpine` (or `nginx:alpine`), and the build reaches the npm registry, Corepack's downloads and Alpine's package index.

Complete examples are in [`examples/projects`](./schemas.md#examples).
