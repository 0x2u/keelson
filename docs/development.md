# Development

Keelson is a monorepo. Each part has its own tests, and CI (`.github/workflows`) runs them on every push.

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

`scripts/build-agent.sh [VERSION] [OUT_DIR]` builds static binaries for Linux and macOS, amd64 and arm64, with `SHA256SUMS`, into `dist/agent`. `scripts/local-agent.sh` runs an agent for the dashboard's `local` server entry. The commands and flags of the agent are in [The agent](./reference/agent.md), the configuration files in [Configuration](./reference/configuration.md).

The configuration schema lives in `agent/internal/model` (`types.go` is the list of keys, `validate*.go` the rules, `defaults.go`, `build_defaults.go` and `platform_defaults.go` what a key left out means). The API shapes live in `agent/internal/apitypes`, and `apitypes/endpoints.go` is the table of every route.

Tests that need a real Docker engine (or a Caddy container) are skipped unless you ask for them:

```bash
KEELSON_DOCKER_TEST=1 KEELSON_CADDY_TEST=1 go test -run '^TestReal' ./internal/...
```

They use images already on the host (`alpine`, `nginx:alpine`, `postgres:16-alpine`, `caddy:2-alpine`) and never pull, and the ones in `internal/build` need an engine that supports the classic builder (they do not pass on every Docker Desktop configuration). CI runs them in the *Agent on a real engine* job. `scripts/demo-rollback.sh` is the end-to-end version of a failed deployment, run by CI as *Failed deployment demo*.

### Generated files

Two things are generated from the agent's Go types, and CI fails when what is committed differs:

```bash
cd agent
go run ./cmd/genschema        # docs/json-schema/{project,server}.schema.json, from internal/model and its comments
go run ./cmd/gentypes         # contract/types.ts and contract/endpoints.ts, from internal/apitypes
go run ./cmd/genschema -check # fail when the files on disk are stale (what CI runs)
go run ./cmd/gentypes -check
```

Add a key or change its comment, run `genschema`, commit the result. Change an API shape in Go, run `gentypes`, commit the result, and update the dashboard (`pnpm run type-check` points at what no longer fits). CI also runs `config validate --strict` on every file of `docs/examples` and checks them against the schemas, so an example that stops being valid fails the build.

## Dashboard

```bash
cd dashboard
pnpm install
pnpm run agent-bin         # builds the agent binaries the dashboard installs over SSH into dashboard/agent-bin (needs Go)
KEELSON_INSECURE_COOKIES=true pnpm run dev   # http://localhost:3000; the first visit is the setup, its token is printed in this terminal
pnpm test && pnpm run lint && pnpm run type-check
pnpm run build
```

To skip the setup, set `KEELSON_DASHBOARD_KEY` and `KEELSON_ADMIN_PASSWORD_HASH` (`pnpm run generate-key`, `pnpm run hash-password`). A `local` server entry is registered from an import file (`dashboard/servers.example.json`; `*.local.json` is git-ignored). The environment variables of the dashboard are in [Hosting](./hosting.md).

`pnpm run test:contract` checks the dashboard's code against `contract/agent/*.json`. `scripts/capture-contract.sh` regenerates those files from a real agent: it builds the agent, starts it on a loopback port with the configuration in `contract/input` (a server file and one project) and a stand-in for the Docker engine and for Caddy's admin API (`scripts/contract-engine.mjs`, so no engine, network or registry is needed), deploys a service and records the answers. CI fails when running it changes a file, because the agent's API shape moved and the dashboard must be checked against it.

## MCP server

```bash
cd mcp && pnpm install && pnpm run build
KEELSON_URL=https://keelson.example.com KEELSON_TOKEN=kst_... node dist/index.js --check   # OK, or why the token does not work
pnpm test && pnpm run lint && pnpm run type-check
```

See [MCP](./mcp.md#6-development).

## Action and installer

`action/deploy.sh` is checked by ShellCheck in CI, and `deploy/` has its own tests (`deploy/tests`: the installer, the updater and the update smoke test), run by the *Install files* and *Install script* jobs. See [GitHub Action](./github-action.md).

## Documentation site

The pages in `docs/` are also built into a [VitePress](https://vitepress.dev) site. `docs/README.md` is the index GitHub shows for the folder and is not part of the site; `docs/index.md` is the site's home page. The sidebar and the menus are in `docs/.vitepress/config.mts`: a new page needs an entry there. The build fails on a dead link.

```bash
cd docs
pnpm install --frozen-lockfile
pnpm run dev                       # http://localhost:5173/keelson/ with live reload
pnpm run build && pnpm run preview # the built site, as GitHub Pages serves it
```

The site is published to `https://0x2u.github.io/keelson/` by `.github/workflows/docs.yml` on each push to `main` that changes `docs/`, with GitHub Pages set to the *GitHub Actions* source in the repository settings. For a custom domain, set the domain in the Pages settings and set the repository variable `DOCS_BASE` to `/`; the workflow passes it to the build. Locally, `DOCS_BASE=/ pnpm run build` does the same.

## Versions and releases

`scripts/version.sh` prints the version of the checkout. The agent, the dashboard and the release all use it: a tag `vX.Y.Z`, `vX.Y.Z-N-gHASH` between tags, `-dirty` for a local change. Releases are tags; the release workflow builds the agent binaries and the dashboard image and attaches `install.sh`. `scripts/deploy-dashboard.sh HOST` builds the dashboard image for a server, sends it over SSH and swaps it in, with a backup and an automatic return to the previous version.

The release workflow only publishes a tag that looks like `vX.Y.Z` (or `vX.Y.Z-rc.1`) and whose commit is on `main`. To rehearse without publishing, run it by hand (`gh workflow run release.yml -f dry_run=true`, or *Actions, release, Run workflow*): every job runs, the image is built and not pushed, and no release is created. On each pull request CI also builds the dashboard image, runs `install.sh` twice against it to check that a re-run keeps the data, runs the real-engine tests and scans the dependencies (`govulncheck`, `pnpm audit --prod --audit-level high`).

## Conventions

- Work happens on feature branches and lands through pull requests; `main` is never committed to directly.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org).
- A key added to the schema is validated, defaulted in `agent/internal/model`, documented in [Configuration](./reference/configuration.md) and covered by an example in `docs/examples`.
- User-visible words follow the [glossary and copy rules](./design.md#glossary-and-copy-rules): **Deploy**, **Roll back**, **Promote**; server, project, service, environment.
