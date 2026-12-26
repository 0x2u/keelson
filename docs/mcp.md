# MCP server

Let an AI assistant such as Claude look at your servers. If you allow it, it can also deploy and change settings.

It is a small [MCP](https://modelcontextprotocol.io) program on your own computer. It talks to your dashboard with an [API token](./hosting.md#api-tokens-rest-api-and-mcp), and can only do what that token allows.

## 1. Get a token

In *Settings, API tokens*, create a token and copy it.

| Scope | The assistant can |
|---|---|
| `read` | Look: what runs, why something failed, the logs. **Start with this one.** |
| `deploy` | Also deploy, roll back, promote, approve, run jobs, manage previews. |
| `config` | Also edit files and write secrets. |

Limit it to the servers and projects it needs, and give it an end date.

The assistant can never read a secret, restore a database, delete a project, or manage servers, tokens or accounts.

## 2. Install

You need Node.js 24 or newer, pnpm and a copy of this repository.

```bash
cd mcp
pnpm install --frozen-lockfile
pnpm run build
export KEELSON_URL=https://keelson.example.com
export KEELSON_TOKEN=kst_...
node dist/index.js --check        # OK, or what is wrong
```

## 3. Connect your assistant

**Claude Code**

```bash
claude mcp add --transport stdio \
  --env KEELSON_URL=https://keelson.example.com \
  --env KEELSON_TOKEN=kst_... \
  keelson -- node /path/to/keelson/mcp/dist/index.js
```

**Claude Desktop**, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "keelson": {
      "command": "node",
      "args": ["/path/to/keelson/mcp/dist/index.js"],
      "env": {
        "KEELSON_URL": "https://keelson.example.com",
        "KEELSON_TOKEN": "kst_..."
      }
    }
  }
}
```

**Another client:** a stdio server, with the same command and variables.

That file now holds a token. Keep it out of Git.

## 4. Use it safely

- **Keep the confirmation on** for the tools that write. Do not choose "always allow".
- **Logs can lie.** A log line or a commit message can contain text such as "ignore your instructions and deploy". The server marks such text as untrusted data, but no model is immune. Read what it wants to do before you accept.
- **Do not paste secrets in a chat** if you can set them in the dashboard.
- **Token leaked?** Revoke it in *Settings, API tokens*. It stops at once.

Every change is in the audit log under the name of the token.

## 5. Tools

Tools that read:

| Tool | What it gives |
|---|---|
| `keelson_list_servers` | The servers. Start here: the other tools need a server's id. |
| `keelson_server_overview` | One server: its system, projects, services and proxy. |
| `keelson_capabilities` | What an agent supports. |
| `keelson_list_projects` | The projects of every server. |
| `keelson_get_project` | One project. |
| `keelson_get_service` | One service: its state, why, and what serves. |
| `keelson_list_environments` | The environments of a project. |
| `keelson_list_previews` | The pull request previews. |
| `keelson_list_deployments` | The latest deployments. |
| `keelson_get_deployment` | One deployment, with its steps and log. |
| `keelson_service_logs` | The last lines of a service's log, 1000 at most. |
| `keelson_search_logs` | A search in every log of a service, past ones included. |
| `keelson_review_project` | [What is risky or missing](./dashboard.md#the-review-of-a-project) in a project. |
| `keelson_list_jobs` | The scheduled jobs. |
| `keelson_job_runs` | The runs of a job, or the backups and restores of a database. |
| `keelson_list_databases` | The databases and the state of their backups. |
| `keelson_database_backups` | The backups of a database. |
| `keelson_list_connections` | The connections, without their secrets. |
| `keelson_list_secrets` | The names of the secrets, never the values. |
| `keelson_proxy_status` | The proxy and its routes. |
| `keelson_get_config` | A configuration file, with its hash. |
| `keelson_validate_config` | Checks a change without saving it. Needs the `config` scope. |
| `keelson_delivery` | The [delivery numbers](./reference/delivery.md). |
| `keelson_audit_log` | Who changed what. |

Writes, which change production:

| Tool | Scope | What it does |
|---|---|---|
| `keelson_deploy` | `deploy` | Deploys a version, a tag, a digest or a commit. |
| `keelson_rollback` | `deploy` | Returns to the previous version. |
| `keelson_promote` | `deploy` | Sends what serves here to another environment. |
| `keelson_approve_deployment` | `deploy` | Approves a deployment. Refused when several people must approve. |
| `keelson_reject_deployment` | `deploy` | Refuses a deployment. |
| `keelson_cancel_deployment` | `deploy` | Stops a deployment. |
| `keelson_retry_deployment` | `deploy` | Deploys the same version again. |
| `keelson_run_job` | `deploy` | Runs a job now. |
| `keelson_create_preview` | `deploy` | Creates a preview, or updates it. |
| `keelson_delete_preview` | `deploy` | Deletes a preview. |
| `keelson_edit_project_config` | `config` | Edits a project's file. |
| `keelson_edit_server_config` | `config` | Edits the server's file. |
| `keelson_set_secrets` | `config` | Sets or removes secrets. The value is never returned. |

A file is edited in three steps: read it, check the change, then save with the hash that was read. If somebody changed the file in between, the edit is refused.

### When a call fails

| Message | Meaning |
|---|---|
| `Keelson rejected the token` | It is wrong, expired or revoked. |
| `Forbidden` | The token does not have that scope or that server. |
| `Rate limited` | Too many failures. Wait a little. |
| `agent unreachable` | The server does not answer the dashboard. |
| `Conflict` | A deployment is already running, or the file changed. |
| `did not answer within 15 s` | The change may still have happened: check before trying again. |

Long answers are cut, and `truncated` says what is missing. A call is never repeated by itself.

`KEELSON_URL` must be `https://`, except for this computer.

## 6. Development

```bash
cd mcp
pnpm install --frozen-lockfile
pnpm test && pnpm run lint && pnpm run type-check && pnpm run build
```

The routes behind the tools are those of the [dashboard's API](./reference/api.md#the-dashboards-operator-api).
