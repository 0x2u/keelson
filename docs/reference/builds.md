# Builds

Keelson can build your image from your repository. Add `build:` to a container service. No registry is needed.

- **No Dockerfile?** Use a [preset](#build-presets): Next.js, Node.js, Vite, static files, Python, Go or PHP.
- **You have one?** Keelson uses `Dockerfile` by default.
- **The server is too small?** [Build on another machine](../build-on.md).

```yaml
schema: 2
project: shop
source: {repo: example/shop, branch: main}
services:
  web:
    kind: container
    image: ghcr.io/example/shop      # the name of the image; its tag is the commit
    build:
      preset: nextjs
      memory: 2g
      timeout: 15m
    run: {port: 3000, health: {path: /healthz}}
    on: {push: {branches: [main]}}
```

If a build fails, nothing changes for your visitors, and its log says why.

**A build runs the code of the repository on your server.** Only build what you trust. Pull requests from forks are never built.

## The `build` block

| Key | Default | Meaning |
|---|---|---|
| `preset` | none | `nextjs`, `node`, `vite`, `static`, `python`, `go` or `php`. Instead of a Dockerfile. |
| `dockerfile` | `Dockerfile` | Its path, inside `context`. |
| `context` | `.` | The folder of the repository to build. |
| `target` | none | One stage of the Dockerfile. |
| `args` | none | Build arguments. **Never put a secret here:** they stay visible in the image. |
| `timeout` | `15m` | `1h` at most, download included. |
| `memory` | `2g` | The most memory the build may use. |
| `cpus` | `2` | The most processor cores. |
| `max_source` | `512m` | The largest source accepted. |
| `network` | Docker's default | `host`, or the name of a Docker network. `host` lets the build reach everything the server can: only for code you fully trust. |
| `platform` | the server's | `linux/amd64` or `linux/arm64`. Needs the `docker` command. `memory` and `cpus` are then not applied. |
| `database` | `false` | Lets the build read the service's managed database. |
| `source_hosts` | GitHub's | Where the source may be downloaded from. |
| `on` | this server | The server that builds. |

With `database: true`, the first builds also get `KEELSON_BUILD_DATABASE=1`, until one deployment succeeds. The database is still empty then, and the Dockerfile may create the tables. Later, use a `before_activate` step.

## Where the source comes from

| Source | How |
|---|---|
| **GitHub** | The dashboard gives the agent the address of the commit and a short-lived token, used once and never stored. |
| **A folder on the server** | `source.dir`, an absolute path. |

The agent only downloads over HTTPS, from the hosts in `source_hosts`, and only the repository named in the project's file. It refuses files that would land outside the folder.

### A public repository, with no GitHub connection

It works with no account: in *New project, From a repository*, type `owner/repo`.

**A push does not deploy by itself then**, because nothing tells the dashboard about it. Press *Deploy latest*. To deploy on each push, connect GitHub in *Settings, Integrations*, then add a push trigger to the service. The project stays as it is.

If the download fails with `404`, the repository is probably private: connect GitHub.

## Build presets

The agent writes the Dockerfile. You choose the preset. The Node.js ones need a `package.json`, `go` needs a `go.mod`, and `static` needs nothing when there is nothing to build.

| Preset | Builds | Runs |
|---|---|---|
| `nextjs` | `next build` | `next start` |
| `node` | The `build` script, if there is one | The `start` script |
| `vite` | The `build` script | The files in `dist`, with nginx |
| `static` | Nothing, or `build_command` | The files in `output_dir`, with nginx |
| `python` | The dependencies, then `build_command` | `start`, else the `main.py`, `app.py`, `bot.py`, `server.py` or `run.py` at the root |
| `go` | The program at the root of the module, or the only one it has | That program |
| `php` | `composer install`, then the `build` script of `package.json`, if there is one | The pages in `public`, `web` or `webroot`, else at the root |

| Key | For | Default |
|---|---|---|
| `install` | all | From the lockfile: pnpm, yarn, npm or Bun; uv, Poetry, Pipenv or pip; `go mod download`; `composer install --no-dev` |
| `build_command` | all | `<package manager> run build`. Nothing for `python`. For `go`, it writes the program to `/out/app`: `go build -o /out/app ./cmd/api`. |
| `start` | `nextjs`, `node`, `python`, `go`, `php` | The one above. A Go program is called `app`: `app serve`. For `php`, `keelson-serve` serves the pages: `php artisan migrate --force && keelson-serve`. |
| `output_dir` | `vite`, `static`, `php` | `dist`. `.` serves the whole repository. For `php`, the folder of the pages, found by itself. |
| `node` | the Node.js ones, `php` | `22`. 18 is the oldest. |
| `python` | `python` | `"3.12"`, in quotes |
| `php` | `php` | `"8.4"`, in quotes. 8.2 is the oldest. |
| `keep` | `nextjs`, `node`, `python`, `go`, `php` | Nothing. The files that outlive a deployment: [below](#files-to-keep). |
| `spa` | `vite`, `static` | `true`: unknown paths open `index.html`. `false`: they answer 404. |
| `standalone` | `nextjs` | `false`. `true` makes a much smaller image, and needs `output: "standalone"` in `next.config`. |

- **The port** is `run.port`, given to the application as `PORT`. It must listen on `0.0.0.0`, not on `localhost`. Without `run.port`: 3000 for `nextjs` and `node`, 8080 for the others. nginx needs 1024 or more.
- The image does not run as root. It checks itself the way `run.health` says: a page, a port, or nothing.
- **Bun** is added when the repository has its lockfile, or when a command calls `bun`. Node.js stays there too, for the scripts that need it.
- **Go** is the version `go.mod` asks for. A program that needs cgo builds too.
- **Python** packages that must be compiled are, and find the PostgreSQL client. Those that need another system library need a Dockerfile.
- **PHP** runs in [FrankenPHP](https://frankenphp.dev), a web server with PHP inside. It has the usual extensions (MySQL, PostgreSQL, Redis, GD, intl, zip...), and those `composer.json` asks for. An upload can weigh 64 MB. `.htaccess` files are not read; hidden files, `vendor` and database files are never served.
- `NEXT_PUBLIC_*` values go in `args`.
- The build needs access to Docker Hub and to the registry of the language (npm, PyPI, the Go proxy, Packagist).
- A file named `.keelson.Dockerfile` in your repository is refused, not replaced.

### Files to keep

A deployment replaces the container, and everything the program wrote in it. Name what must stay: a SQLite file, the files your visitors send.

```yaml
services:
  web:
    kind: container
    build: {preset: python, start: python app.py, keep: [data/app.db, uploads/]}
    run: {strategy: replace, order: stop_first, port: 8000, volumes: ["data:/data"]}
resources: {volumes: {data: {}}}
```

- Paths are relative to `context`. **A folder ends with `/`.**
- The program does not change: it writes where it always did. Keelson puts these files in the volume mounted at `/data`.
- What the repository already has at these paths is copied once, when the volume has nothing there. Later changes of it in the repository are not used.
- A program that replaces a file instead of writing in it, as some do with JSON, needs the folder of that file here.
- SQLite makes two more files next to its own. They are kept too.
- `replace` and `stop_first` stop the old version before the new one starts, so a deployment cuts the service for a few seconds. Two programs writing the same files could lose some.
- In a [preview](./previews.md), these files disappear with the preview.
- To save them every night, [back up the volume](./databases.md#volumes).
- With your own Dockerfile, there is no `keep`: mount a volume where your program writes.

**A new project does it for you.** It finds the files in the code, shows them under *Files to keep*, and writes the volume. It adds the nightly backup when the server has a backup key.

**On a project you already have,** copy the files out of the container before the first deployment with `keep`: that deployment starts from what the repository has.

## What is recognised

When you create a project from a repository, the dashboard proposes its services from what it finds. You can change everything before the file is written.

| Found | Proposed |
|---|---|
| A `Dockerfile` | A container built from it. One that takes no code and starts nothing is left aside. |
| Next.js | The `nextjs` preset, or files with `output: "export"` |
| Nuxt | A Node.js server, or files when `build` runs `nuxt generate` |
| SvelteKit | A Node.js server, or files with the static adapter. The automatic adapter is told to make a server. |
| React Router, Remix | A Node.js server, or files with `ssr: false` |
| Astro | Files, or a Node.js server with `@astrojs/node` |
| Angular | Files, or a Node.js server when `angular.json` has one |
| TanStack Start | A Node.js server. It needs the `nitro` plugin. |
| Vite, Create React App, Gatsby, Docusaurus, VitePress, Eleventy | Files |
| Express, Fastify, NestJS, Hono, Koa, Elysia, `Bun.serve`, or a `start` script | A Node.js or Bun server |
| FastAPI, Starlette, Litestar, Quart | A server run by uvicorn |
| Flask, Django | A server run by gunicorn. Django migrates its database and gathers its static files. |
| Streamlit, Gradio | A server |
| Laravel | A server that migrates its database, with a worker for the jobs of `app/Jobs` and one for the schedule when it uses a database server |
| Symfony | A server that runs its Doctrine migrations |
| An `index.php` | A server |
| A Python, Node.js or Go script that does its work and ends | A [job](./jobs.md#a-script-of-your-repository), run when you start it or at set times |
| A bot, a worker, a loop | A container with no port |
| A PostgreSQL or MySQL client, or a Prisma schema | A [managed database](./databases.md) with nightly backups, its address in the variables the code reads: `DATABASE_URL`, or `DB_HOST`, `DB_USER` and the like |
| A Redis client: ioredis, BullMQ, Celery, go-redis... | A [Redis](./databases.md#redis), its address in the variables the code reads: `REDIS_URL`, `REDIS_HOST` and `REDIS_PORT`, `CELERY_BROKER_URL` |
| A compose file with only databases and tools | The code of the repository, with those databases |
| Go | The program at the root, or the one of `cmd/` named like a server |
| A `Procfile` next to Python or Go | Its `web` command, and its `release` command before each new version |

**For an API, there is nothing to add.** The port is read in the code. The health check asks `/health`, `/healthz`, `/ping` or the home page when the code has one. If it has none, it only checks that the port is open.

**For a script**, you choose when it runs: all the time, at set times or when you start it. Keelson proposes one from the code; check it when it could not tell.

**The files it writes** are read in the code too: SQLite, Prisma with SQLite, Multer, `UPLOAD_FOLDER`, `MEDIA_ROOT`. See [files to keep](#files-to-keep).

**The Python version** is the one of `.python-version`, `runtime.txt` or `pyproject.toml`. **The PHP version** is one that `composer.json` takes.

**Laravel** needs nothing else: `APP_KEY` is made with the project, and `DB_CONNECTION` of `.env.example` chooses the database. With SQLite there is no worker, since two programs cannot share the file: queued jobs run at once, and the schedule is not started.

**In a monorepo**, each application is a service, built from the root of the repository with the lockfile it shares. The packages that the others only import are left out. Turborepo is used when it is there.

## Good to know

- **Docker's classic builder is used**, so `RUN --mount` is not available.
- Base images are downloaded without a login, unless the server has a [registry connection](./connections.md).
- **Long logs** keep the first and the last 2,000 lines, so the error is always there.
- **A rollback** works as long as the image is kept: `run.keep_images`, 3 by default.
- A [preview](./previews.md) is built the same way.
- `static` and `files` services have no `build:`. They use [steps](./deployments.md#steps).

### Disk and cache

Old images are removed after each deployment. The build cache is not, unless you set a limit in the server's file:

```yaml
platform:
  retention: {build_cache: 10GiB}
```

To free space now, use **Clean up** on the server's *System* page. It shows what will go before you confirm. It only removes unused cache, and images that Keelson built and nothing needs. It never touches volumes or images you made.

## The build queue

One build runs at a time on a server, and 20 can wait. Change it in the server's file:

```yaml
platform:
  builds: {parallel: 1, queue: 20}
```

## Build machines

`build.on` names another server that builds. The steps are in [Building on another server](../build-on.md).

`platform.build_limits`, in the file of the **builder**, says what it accepts from others. A build above a limit is refused before it starts. Builds for its own services are not checked.

| Key | Default | Meaning |
|---|---|---|
| `memory` | none | |
| `cpus` | `256` | |
| `timeout` | `1h` | |
| `max_source` | `8g` | |
| `source_hosts` | GitHub's | |
| `host_network` | `false` | Allows `network: host`. |
| `keep_images` | `3` | How many built images of a service it keeps. |

`GET /v2/system` shows the queue and the limits under `build`.

Complete files are in [examples](./schemas.md#examples).
