# Environment variables and secrets

A service receives its environment from four places. The last one wins:

1. `env_file`: a `KEY=VALUE` file on the server, no interpolation.
2. `env`: plain `NAME: value` pairs in the service.
3. **Secrets**: the names the service lists in `secrets:`, with the values stored on the agent.
4. What the service `uses`: the fields of a [connection](./connections.md) and the URL of a database of the project.

The agent then sets what it owns itself (the port of a service on host ports, `run.port.env`, default `PORT`). Plain variables belong in the file; anything you would not paste in a repository is a secret.

```yaml
schema: 2
project: shop
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    env: {NODE_ENV: production}
    secrets: [SESSION_SECRET, CRON_SECRET]
    run: {port: 3000}
secrets: [SESSION_SECRET, CRON_SECRET, STRIPE_KEY]
```

## Declaring and setting secrets

A project lists the secret names it uses in `secrets:`, and each service (and each step) lists the ones it receives. A name a service lists but the project does not declare is refused when the file loads. Only declared names accept a value.

Values are **write-only**: set through the API or the dashboard, never written in a file, never returned, never logged. The agent lists names and dates.

## Scopes

A value lives in a scope. For a service the agent reads them from the least to the most precise; the most precise that holds the name wins.

| Scope | Written as | Applies to |
|---|---|---|
| server | `server` | Every project on the server. |
| project | `project:shop` | Every environment of the project. |
| environment | `env:shop/@staging` | One environment. |
| service | `service:shop/web@staging` | One service of one environment. |
| preview | `preview:shop/@previews` | Every environment generated from the template `previews`, and the last word for them. |
| build | `build:shop/web@production` | The variables of a build (see below). |

An environment generated from a template inherits nothing from the one it was copied from: it reads its own scopes and the template's `preview` scope.

## Build variables

A `build` scope holds the variables passed as build arguments in builds of the service. They are **not secret**: a build argument ends up in the image's history, so they are not declared, accept any valid name, and never reach a container's environment. The agent scrubs their values from the build output and from errors.

## Rules

Checked before anything is written; a refusal lists every problem and writes nothing.

- A name is upper case letters, digits and `_`, not starting with a digit, at most 128 characters.
- `PATH`, `HOME`, `HOSTNAME` and anything starting `KEELSON_` are reserved.
- A value is at most 32 KiB; a scope holds at most 200 values and 256 KiB of names and values.

## Changes need a redeployment

A running container never changes. When a secret or a connection a service uses changes, the service is marked **stale** (the dashboard says a redeployment is due) until it is deployed again. The agent compares a hash of the inputs a deployment was given (the names, the scope that won and when each changed, the fingerprints of the connections; never a value) with the hash of the inputs now. The environment is read once when a deployment starts, so a change made meanwhile applies to the next one.

A deployment whose connection is not defined on the server, or has no secret value, or whose database cannot give its URL, ends `blocked` and touches nothing.

## Where they live

Under the data directory (`--data-dir`, default `/var/lib/keelson`): `secrets/` holds one file per scope and `connections/` one per connection, directories `0700`, files `0600`, replaced atomically so a crash leaves the old file or the new one. They are clear text, like an `env_file`: back the directory up as carefully as the data directory it sits in.

## Routes

| Route | Auth | Description |
|---|---|---|
| `GET /v2/secrets?scope=` | read | The names and dates of the secrets of a scope, or of every scope when none is given. Never a value. |
| `PUT /v2/secrets` | signed | `{"scope": "project:shop", "set": {"KEY": "value"}, "unset": ["OLD"]}`. All or nothing. Answers `changed`, `removed` and `stale` (the services that need a redeployment). |
| `DELETE /v2/secrets?scope=` | signed | Deletes every secret of a scope. |

See the [API](./api.md) for authentication and signing.
