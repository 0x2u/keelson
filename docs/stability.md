# Versions and compatibility

**From 1.0 on, updating inside 1.x never asks you to change a file, a script or an alert.** Only a new major version (2.0) can. Keelson follows [Semantic Versioning](https://semver.org/).

## What an update never breaks

| What | The promise |
|---|---|
| **Your files** (`server.yaml`, `projects.d/*.yaml`) | A file accepted by one 1.x version is accepted by the next ones, and means the same. New keys are optional. |
| **Your data** | A new version upgrades the databases of an older one, after a copy. Every older backup can be restored. |
| **The APIs** (`/v2` and `/api/v1`), token scopes and [MCP](./mcp.md) tools | Same routes, same fields. New ones can appear: ignore those you do not know. |
| **The [GitHub Action](./github-action.md)** | Same inputs and outputs. |
| **[Metrics](./reference/metrics.md)** | Same names, types and labels. |
| **[Alerts](./reference/notifications.md)** sent to a `webhook` | Same event names and fields. New events can appear. |
| **The command line** and the install scripts | Same commands and options. |

Automated tests hold the first and third lines: they replay the files and answers of past releases.

## What can change

- The pages of the dashboard, and the wording of messages and logs. In a script, read codes and fields, not sentences.
- [Planned features](./limitations.md#planned-features): their names are reserved and mean nothing yet.
- The names of containers and files that Keelson makes on a server.
- Defaults that must follow the outside world, such as image versions and TLS settings.
- Whatever a security fix requires. The changelog says so under *Security*.

## Update order

**The dashboard first, then the agents.** You can skip versions.

- A dashboard works with every older 1.x agent. What needs a newer agent says so.
- An agent newer than the dashboard keeps working, but the dashboard may not show what is new.
- **There is no downgrade.** To go back, restore the copy made before the update. [How to update](./hosting.md#upgrading).

## When something is removed

It is announced in the changelog under *Deprecated*, and keeps working until 2.0. For a key in a file, the editor and `keelson-agent config validate` also warn you and name what replaces it.

## Fixes

Fixes go in a new version, not in older ones. To hear about it, look at *Settings, About* or watch the releases on GitHub.

Found a security problem? See [SECURITY.md](https://github.com/0x2u/keelson/blob/main/SECURITY.md).
