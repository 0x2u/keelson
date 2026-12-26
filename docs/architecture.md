# Architecture

Keelson has two parts:

- **An agent on each server.** It does the work.
- **One dashboard.** It shows and edits what the agents do.

If the dashboard is off, your sites, backups and alerts go on.

```mermaid
flowchart LR
  B[Browser] --> D[Dashboard]
  GH[GitHub] --> D
  CI[GitHub Action] -- "signed request" --> A1
  subgraph S1["Server A"]
    A1[Agent] --> K1[Docker]
    A1 --> P1[Caddy]
  end
  subgraph S2["Server B"]
    A2[Agent] --> K2[Docker]
    A2 --> P2[Caddy]
  end
  D -- "calls, with certificates" --> A1
  A2 -- "calls (default)" --> D
  A1 -- alerts --> N[Telegram, Slack, mail, webhook]
  A2 -- alerts --> N
```

## The parts

| Part | Where | What it is |
|---|---|---|
| **Agent** (`agent/`) | Every server | One Go program. It drives Docker and Caddy. [Reference](./reference/agent.md) |
| **Dashboard** (`dashboard/`) | One machine | A Next.js application. [Install](./hosting.md) |
| **GitHub Action** (`action/`) | Your CI | Asks an agent to deploy. [Guide](./github-action.md) |
| **MCP server** (`mcp/`) | Your computer | Connects an AI assistant to the dashboard. [Guide](./mcp.md) |

## How they talk

**The agent calls the dashboard** by default. It opens one HTTPS connection and keeps it. The server needs no open port. [Details](./reference/relay.md)

**The dashboard can call the agent** instead, with certificates on both sides. A CI job needs this too, since it calls the agent directly. [Details](./reference/servers.md#other-ways-to-add-a-server)

The [API](./reference/api.md) is the same in both cases. Your browser only talks to the dashboard, and databases are never exposed.

## Where things are kept

| What | Where |
|---|---|
| What must run: projects, services, domains | YAML files on each server. The dashboard edits them, and so can you. Each change has a version. |
| History: deployments, runs, audit log | A SQLite database on each server |
| Secrets | Files on each server that nobody can read back through Keelson |
| Accounts, sessions, the list of servers | The dashboard, encrypted where it matters |

**Losing the dashboard means adding your servers again, not losing your sites.** Its data can be [backed up](./hosting.md#what-to-back-up).

The agent controls Docker, which amounts to root on its server. What protects it is in the [security model](./reference/security.md).

## Why these choices

| Choice | Reason |
|---|---|
| Go | One file to install, little memory. |
| Caddy | Certificates by itself, and routes that change without a restart. |
| YAML and SQLite | No database to run. Files you can read and copy. |
