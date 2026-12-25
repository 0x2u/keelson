# Versions and compatibility

Keelson follows [Semantic Versioning](https://semver.org/). From 1.0 on, an update inside a major version (1.2 to 1.3) does not ask you to change a file, a script or an alert rule. This page says what that covers, what it does not, and how a break would be announced.

## What stays compatible within 1.x

| What | The promise |
|---|---|
| **Configuration files** (`schema: 2`, `server.yaml` and `projects.d/*.yaml`) | A file that a 1.x agent accepts is accepted by every later 1.x agent, and means the same. New keys are optional, and leaving one out keeps the behaviour there was before it existed |
| **The agent's API** (`/v2`) | Endpoints, their credential, the fields of the answers and what a request needs. New endpoints and new fields appear: ignore the ones you do not know |
| **The dashboard's API** (`/api/v1`), its token scopes, and the tools of the [MCP server](./mcp.md) | The same |
| **The [GitHub Action](./github-action.md)** | Its inputs and outputs |
| **Metrics** (`GET /v2/metrics`) | The names, types and labels in [Metrics](./reference/metrics.md) |
| **Events** in [notifications](./reference/notifications.md) and the payload of a `webhook` channel | Event names and payload fields. New events appear: a channel that lists its events only gets those |
| **The command line** of `keelson-agent` and the scripts of `deploy/` | The commands and flags in [The agent](./reference/agent.md) and [Hosting](./hosting.md) |
| **Your data** | A newer version opens the databases of an older one and upgrades them, after a copy. Backups made by any earlier version can be restored |

Two of these are held by tests that keep what a past release accepted and answered: its example files (`agent/internal/model/testdata/compat`) and the shape of its API (`agent/internal/apitypes/testdata`). A change that breaks one of them does not pass CI.

## What may change in any release

- The pages of the dashboard, their addresses, and the wording of messages, logs and notifications. Read codes and fields in a script, not sentences.
- What the schema only *reserves* ([Known limits](./limitations.md)): those keys are refused today and have no meaning yet.
- What a container, a file or a directory made by Keelson is called on the server, and the files in its data directory.
- The defaults that have to follow the world to stay safe: the pinned image of a tool, the versions of the templates, the TLS settings of the proxy.
- Anything a security fix leaves no other way to fix. The changelog says so under *Security*.

## The versions of the dashboard and the agents

Update the dashboard first, then the agents, one minor version or several at a time. In between:

- A dashboard works with the agents of every earlier 1.x version. What needs a newer agent says so where it would be, and the rest works.
- An agent newer than its dashboard keeps deploying, backing up and alerting, but the dashboard may not show what is new in it.
- **There is no downgrade.** A database that was upgraded is refused by an older version. To go back, restore the copy that was taken before the update ([Upgrading](./hosting.md#upgrading)).

## How something goes away

A key, an endpoint or a flag that is to be removed in 2.0 is first announced in the changelog under *Deprecated* and keeps working for the rest of 1.x. The release that deprecates a configuration key also makes `keelson-agent config validate` and the dashboard's editor warn about it, with what replaces it.

## Which versions get fixes

The latest release. Fixes, security ones included, come in a new version, not in a patch of an older one: updating inside 1.x is meant to be safe enough for that. To hear of a release, see *Settings, About* in the dashboard or watch the repository's releases on GitHub. Security reports go through [SECURITY.md](https://github.com/0x2u/keelson/blob/main/SECURITY.md).
