# Templates

Start a known application in a few clicks: *New project, Start from a template*. You see the file before anything is created.

| Template | What it is | Image | Data |
|---|---|---|---|
| Uptime Kuma | Watches websites, with alerts | `louislam/uptime-kuma:2.5.13` | `/app/data` |
| Vaultwarden | Password manager. **Needs a domain.** | `vaultwarden/server:1.37.5-alpine` | `/data` |
| Memos | Notes in Markdown | `neosmemo/memos:26.11.3` | `/var/opt/memos` |
| Actual Budget | Personal budget | `actualbudget/actual-server:26.12.0-alpine` | `/data` |
| nginx | A welcome page, to test a domain | `nginx:1.30.8-alpine` | none |
| whoami | Shows the request it received | `traefik/whoami:v1.12.0` | none |

An application that keeps data stops for a moment when it is updated: two copies on the same files would damage them.

## Back up its data

- **The server already has a backup key for its databases:** a nightly backup, at 03:00 UTC, is added to the file. You can change it or remove it.
- **It has none:** once deployed, press *Back it up* on the service's page, and give a [public key](./reference/databases.md#encryption).

Choose a destination outside the server.

## Add a template

A template is one entry in `dashboard/lib/templates-data.ts`.

1. Choose an application that runs from **one public image**, keeps its own data and has a health page.
2. Fix the exact version, never `latest`. Start it once with its volume and check the health page.
3. Fill in the entry: `id`, `name`, `summary`, `image`, `port`, `health`, `data`. Optional: `env`, `hostEnv` (`{host}` becomes the domain), `requiresDomain`, `after`.
4. Variable names must be in capitals. An application that needs a secret to start cannot be a template.
5. Run `pnpm exec vitest run tests/templates.test.ts` in `dashboard/`.
