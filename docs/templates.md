# Templates

*New project, Start from a template* creates a project for a well-known app in two clicks. A template is the project file you would write yourself: one container service from one **pinned** image, its data in one named volume, a port and a health path. You read the file, name the project, choose the server and, if you like, give it a domain; nothing is written before you press *Create*.

| Template | What it is | Image | Data |
|---|---|---|---|
| Uptime Kuma | Monitor of websites and services, with alerts and status pages | `louislam/uptime-kuma:2.5.13` | `/app/data` (SQLite) |
| Vaultwarden | Bitwarden-compatible password manager server (needs a domain: its web vault only works over HTTPS) | `vaultwarden/server:1.37.5-alpine` | `/data` |
| Memos | Private notes in Markdown | `neosmemo/memos:26.11.3` | `/var/opt/memos` |
| Actual Budget | Personal finance and budgets | `actualbudget/actual-server:26.12.0-alpine` | `/data` |
| nginx | The nginx welcome page: the smallest proof that a domain and a certificate work | `nginx:1.30.8-alpine` | none |
| whoami | Prints the request it received, to test routing | `traefik/whoami:v1.12.0` | none |

An app that keeps data is replaced in place and never runs twice at once (`strategy: replace`, `order: stop_first`): two instances on one SQLite file would corrupt it. A template never carries a secret: an app that needs one from the start is not a template.

## Adding a template

A template is one entry of `TEMPLATES` in `dashboard/lib/templates-data.ts`. To add one:

1. Pick an app that runs from **one public image** with embedded storage (no companion database) and a health URL that answers `2xx` once it has started.
2. Pin the image to an exact version, never `latest`. Start it with its data volume (`docker run -v <volume>:<path> ...`) and check that the health path answers. Some images refuse to start without a persistent volume.
3. Add the entry: `id`, `name`, `summary`, `image`, `port`, `health`, `data`, optional `env` and `hostEnv` (variables that carry the domain: `{host}` is replaced by it), `requiresDomain` when the app is unusable without one, an `after` sentence and the day you tested it.
4. Variable names must be upper case: the agent refuses others, and some apps read lower-case ones, which then cannot be a template.
5. Run `pnpm exec vitest run tests/templates.test.ts`: it renders every template with and without a domain and checks it. Validate the files with `keelson-agent config validate --strict` as well.
