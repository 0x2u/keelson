# Environment variables and secrets

- **Plain value?** Write it in the project's file, under `env`.
- **Anything you would not put in a repository?** Make it a secret.

```yaml
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    env: {NODE_ENV: production}
    secrets: [SESSION_SECRET]          # what this service receives
    run: {port: 3000}
secrets: [SESSION_SECRET, STRIPE_KEY]  # what the project uses
```

## Declaring and setting secrets

1. List the name in `secrets:`, for the project and for each service that needs it.
2. Set its value on the project's *Resources* page.
3. **Redeploy the service.** A running container keeps its old values. The console says when a redeployment is due.

A value is never shown again, by the dashboard or the API. You see names and dates only.

**A new project makes some by itself.** `SECRET_KEY`, `JWT_SECRET`, `SESSION_SECRET`, `NEXTAUTH_SECRET`, the `APP_KEY` of Laravel and the like only have to be random: when you create a project from the dashboard, those it lists and that have no value get one. It tells you which. Set your own on the *Resources* page if you move an application that already has one.

If a name is listed by a service and not by the project, the file is refused.

## Which value wins

When the same name comes from several places, the last one wins:

1. `env_file`: a `KEY=VALUE` file on the server
2. `env`
3. Secrets
4. What the service `uses`: a [connection](./connections.md) or a database

The agent also sets the port (`PORT` by default) when the service runs on ports of the host.

## Scopes

A secret can be set for the whole server or for one service. The most precise one wins.

| Scope | Written as | For |
|---|---|---|
| Server | `server` | Every project on the server |
| Project | `project:shop` | Every environment of the project |
| Environment | `env:shop/@staging` | One environment |
| Service | `service:shop/web@staging` | One service in one environment |
| Preview | `preview:shop/@previews` | Every preview made from this template |
| Build | `build:shop/web@production` | Build arguments, below |

A preview does not inherit the secrets of production.

## Build variables

Values set in the `build` scope are given to the build as arguments. **They are not secret:** they stay visible in the image. They never reach the running container.

## Rules

- A name has capital letters, digits and `_`, 128 characters at most, and does not start with a digit.
- `PATH`, `HOME`, `HOSTNAME` and names starting with `KEELSON_` are reserved.
- A value has 32 KB at most. A scope has 200 values and 256 KB at most.
- If one value is wrong, none is saved.

## If something is missing

A deployment ends `blocked`, and changes nothing, when a connection or a database is not ready.

## Where they are

On the server, in `/var/lib/keelson/secrets` and `/var/lib/keelson/connections`. They are plain files that only root and the agent can read. The [backup of the server](./databases.md#the-server-itself) includes them, encrypted.

## Routes

| Route | Auth | What it does |
|---|---|---|
| `GET /v2/secrets?scope=` | read | Names and dates. |
| `PUT /v2/secrets` | signed | `{"scope": "project:shop", "set": {"KEY": "value"}, "unset": ["OLD"]}`. Answers `changed`, `removed`, and `stale`: the services to redeploy. |
| `DELETE /v2/secrets?scope=` | signed | Deletes all the secrets of a scope. |
