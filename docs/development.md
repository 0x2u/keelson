# Development

How to build and test Keelson. Each folder is a separate part with its own tests, and CI runs them on every push.

| Directory | What | Needs |
|---|---|---|
| `agent/` | The Go agent (`keelson-agent`) | Go 1.27 and, for the full test suite, a Docker engine |
| `dashboard/` | The Next.js dashboard | Node.js 24 or newer (it uses the built-in `node:sqlite`) and pnpm |
| `mcp/` | The MCP server | Node.js 24 or newer and pnpm |
| `action/` | The GitHub Action (a composite action over a shell script) | `curl`, `openssl`, `jq` |
| `deploy/` | `install.sh` and the compose files for the dashboard | Docker with the compose plugin 2.24 or newer |
| `contract/` | The shapes of the agent API (`types.ts`, `endpoints.ts`, generated) and what a real agent answers to the dashboard's requests (`agent/*.json`, captured) | |
| `scripts/` | Build, version and deployment helpers | |
| `docs/` | This documentation, `docs/examples/` and the JSON Schemas in `docs/json-schema/` | |

## Agent

```bash
cd agent
go build -o bin/keelson-agent ./cmd/keelson-agent
go test -race ./...
go vet ./... && gofmt -l .

# check a configuration offline, with the file and line of each problem
./bin/keelson-agent config validate --config-dir /etc/keelson --strict   # server.yaml and projects.d/*.yaml
# local CLI, no token needed (queries the Docker engine directly)
./bin/keelson-agent ps -a
./bin/keelson-agent logs -f -n 50 <container>
```

- `scripts/build-agent.sh [VERSION] [OUT_DIR]` builds the agent for Linux and macOS, amd64 and arm64, into `dist/agent`.
- `scripts/local-agent.sh` runs an agent for the dashboard's `local` server.
- Its commands are in [The agent](./reference/agent.md), its files in [Configuration](./reference/configuration.md).

| Where | What |
|---|---|
| `agent/internal/model` | The configuration: keys in `types.go`, rules in `validate*.go`, defaults in `*defaults.go` |
| `agent/internal/apitypes` | The shapes of the API. Every route is in `endpoints.go`. |

Tests that need Docker or Caddy are skipped unless you ask:

```bash
KEELSON_DOCKER_TEST=1 KEELSON_CADDY_TEST=1 go test -run '^TestReal' ./internal/...
```

- They never download an image. You need `alpine`, `nginx:alpine`, `postgres:16-alpine` and `caddy:2-alpine`.
- Those in `internal/build` need Docker's classic builder, and may fail on Docker Desktop.
- `scripts/demo-rollback.sh` shows a failed deployment from start to end.

### Generated files

Two things are generated from the Go types. CI fails when they are out of date:

```bash
cd agent
go run ./cmd/genschema        # docs/json-schema/{project,server}.schema.json, from internal/model and its comments
go run ./cmd/gentypes         # contract/types.ts and contract/endpoints.ts, from internal/apitypes
go run ./cmd/genschema -check # fail when the files on disk are stale (what CI runs)
go run ./cmd/gentypes -check
```

- **You changed a configuration key or its comment:** run `genschema`.
- **You changed the API:** run `gentypes`, then `pnpm run type-check` in the dashboard.

CI also validates every file of `docs/examples`.

## Dashboard

```bash
cd dashboard
pnpm install
pnpm run agent-bin         # builds the agent binaries the dashboard installs over SSH into dashboard/agent-bin (needs Go)
KEELSON_INSECURE_COOKIES=true pnpm run dev   # http://localhost:3000; the first visit is the setup, its token is printed in this terminal
pnpm test && pnpm run lint && pnpm run type-check
pnpm run build
```

- **To skip the setup**, set `KEELSON_DASHBOARD_KEY` and `KEELSON_ADMIN_PASSWORD_HASH`. Make them with `pnpm run generate-key` and `pnpm run hash-password`.
- **To add servers from a file**, start from `dashboard/servers.example.json`. Git ignores `*.local.json`.
- The other variables are in [Settings of the dashboard](./reference/dashboard.md).

**The contract with the agent** is in `contract/agent/*.json`: real answers of an agent.

- `pnpm run test:contract` checks the dashboard against them.
- `scripts/capture-contract.sh` records them again. It needs neither Docker nor a network. CI fails if the result differs from what is committed.

## MCP server

```bash
cd mcp && pnpm install && pnpm run build
KEELSON_URL=https://keelson.example.com KEELSON_TOKEN=kst_... node dist/index.js --check   # OK, or why the token does not work
pnpm test && pnpm run lint && pnpm run type-check
```

See [MCP](./mcp.md#6-development).

## Action and installer

CI checks `action/deploy.sh` with ShellCheck, and runs the tests in `deploy/tests` for the installer and the updater.

## Documentation site

The pages of `docs/` also make a [VitePress](https://vitepress.dev) site.

- `docs/index.md` has the words of its home page, and `docs/.vitepress/theme/Home.vue` its layout. `docs/README.md` is only for GitHub.
- Its colours, in `docs/.vitepress/theme/theme.css`, are copied from the dashboard's `globals.css`. Change both.
- A new page needs an entry in `docs/.vitepress/config.mts`.
- A dead link fails the build.
- Screenshots are in dark mode.
- Write short sentences. Put the step or the answer first, and the details in `docs/reference`.

```bash
cd docs
pnpm install --frozen-lockfile
pnpm run dev                       # http://localhost:5173/keelson/ with live reload
pnpm run build && pnpm run preview # the built site, as GitHub Pages serves it
```

It is published to `https://0x2u.github.io/keelson/` when `docs/` changes on `main`. For another domain, set it in the Pages settings of the repository, and set the variable `DOCS_BASE` to `/`.

## Versions and releases

- **A release is a tag** on `main`, such as `vX.Y.Z` or `vX.Y.Z-rc.1`. The release workflow then builds the agent, the dashboard image and `install.sh`.
- **To rehearse:** `gh workflow run release.yml -f dry_run=true`. Nothing is published.
- **To try a change on a server:** `scripts/deploy-dashboard.sh HOST` builds the dashboard, sends it over SSH and goes back if it fails.
- `scripts/version.sh` prints the version of your copy.

On each pull request, CI also builds the image, runs `install.sh` twice to check that the data stays, runs the tests with Docker, and scans the dependencies.

## Conventions

- Work happens on feature branches and lands through pull requests; `main` is never committed to directly.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org).
- A key added to the schema is validated, defaulted in `agent/internal/model`, documented in [Configuration](./reference/configuration.md) and covered by an example in `docs/examples`.
- User-visible words follow the [glossary and copy rules](./design.md#glossary-and-copy-rules): **Deploy**, **Roll back**, **Promote**; server, project, service, environment.
