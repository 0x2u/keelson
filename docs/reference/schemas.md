# JSON Schemas and examples

These files are part of the documentation. They are generated or checked with the agent, so they match the version this site describes.

## JSON Schemas

Point your editor's YAML support at them to get completion and errors while you write a configuration file. See [Configuration](./configuration.md) for what each key means.

| File | Validates |
|---|---|
| [`server.schema.json`](../json-schema/server.schema.json) | The server file, `server.yaml` |
| [`project.schema.json`](../json-schema/project.schema.json) | A project file, in `projects.d/` |

## Examples

Complete files, each starting with a comment saying what it shows. All of them pass `keelson-agent config validate --strict`.

| File | Shows |
|---|---|
| [`server.yaml`](../examples/server.yaml) | A server file: proxy, platform limits, connections, notifications |
| [`projects/shop.yaml`](../examples/projects/shop.yaml) | A Next.js service with PostgreSQL, a migration, staging on another server, previews, jobs |
| [`projects/web-image.yaml`](../examples/projects/web-image.yaml) | A public image behind a domain, a worker, a redirect |
| [`projects/static-site.yaml`](../examples/projects/static-site.yaml) | A static site built then published |
| [`projects/monorepo.yaml`](../examples/projects/monorepo.yaml) | An API, a static site and an extension from one repository, built on another machine |
| [`projects/web-extension.yaml`](../examples/projects/web-extension.yaml) | A signed browser extension served by a `files` service |
| [`projects/api-only.yaml`](../examples/projects/api-only.yaml) | An API and a queue consumer with Redis |
| [`projects/discord-bot.yaml`](../examples/projects/discord-bot.yaml) | Bots with no route, replaced in place |
| [`projects/sqlite-app.yaml`](../examples/projects/sqlite-app.yaml) | A SQLite service replaced in place |
| [`projects/game-server.yaml`](../examples/projects/game-server.yaml) | A raw TCP service published directly |
| [`projects/keelson-self.yaml`](../examples/projects/keelson-self.yaml) | The dashboard managing itself, a stopped service |

## Prometheus rules and fail2ban filters

| File | Shows |
|---|---|
| [`prometheus/prometheus.yml`](../examples/prometheus/prometheus.yml) | A scrape configuration for `GET /v2/metrics` |
| [`prometheus/keelson.rules.yml`](../examples/prometheus/keelson.rules.yml) | Alert rules |
| [`prometheus/keelson.rules.test.yml`](../examples/prometheus/keelson.rules.test.yml) | Unit tests for the rules, run with `promtool test rules` |
| [`fail2ban-caddy/caddy-404flood.conf`](../examples/fail2ban-caddy/caddy-404flood.conf) | A fail2ban filter for floods of 404 answers in Caddy's JSON access log |
| [`fail2ban-caddy/caddy-scanner.conf`](../examples/fail2ban-caddy/caddy-scanner.conf) | A fail2ban filter for scanners probing known paths |

Files the loader refuses because they use planned features are in [`examples/reserved`](https://github.com/0x2u/keelson/tree/main/docs/examples/reserved) in the repository.
