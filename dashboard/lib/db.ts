import "server-only";
import { chmodSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * migrations[i] upgrades the schema from version i to i+1. A released entry is never edited: a change is a new entry.
 * The first entry is the whole schema of the v2 model: the dashboard was unpublished when it was written, so no database
 * of an earlier shape exists and none is migrated.
 */
export const migrations: string[] = [
  `
  CREATE TABLE servers (
    id                    TEXT PRIMARY KEY,
    name                  TEXT NOT NULL UNIQUE,
    url                   TEXT NOT NULL,
    transport             TEXT NOT NULL DEFAULT 'direct' CHECK (transport IN ('direct', 'relay')),
    -- A machine that connects out is a build machine (serves 0) or a full server that runs services (serves 1).
    serves                INTEGER NOT NULL DEFAULT 0,
    token_enc             TEXT NOT NULL,
    deploy_secret_enc     TEXT,
    ca_cert               TEXT,
    client_cert           TEXT,
    client_key_enc        TEXT,
    -- The address that domains of this server must point at when the agent's URL does not say it. NULL = derive it.
    public_ip             TEXT,
    -- The domain new projects are given a host name under (<project>.<services_domain>). NULL = none: the wizard asks.
    services_domain       TEXT,
    -- When this dashboard last got an answer from the agent, so an unreachable server says since when.
    last_seen_at          INTEGER,
    -- A relay machine proves who it is with a credential of which only the SHA-256 is kept.
    relay_credential_hash TEXT,
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX servers_relay_credential ON servers (relay_credential_hash) WHERE relay_credential_hash IS NOT NULL;

  -- Single-use enrolment codes, kept as their SHA-256. 'enrol' makes a server of the machine that spends it; 'upgrade' only
  -- lets the server it was made for (server_id) download the agent to replace its own.
  CREATE TABLE relay_codes (
    code_hash  TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at    INTEGER,
    kind       TEXT NOT NULL DEFAULT 'enrol',
    server_id  TEXT
  );

  -- Second factors, sessions and the audit trail. One operator: the factor row is a singleton.
  CREATE TABLE auth_factor (
    id                INTEGER PRIMARY KEY CHECK (id = 1),
    totp_secret_enc   TEXT,
    totp_confirmed_at INTEGER,
    totp_last_step    INTEGER NOT NULL DEFAULT -1
  );
  INSERT INTO auth_factor (id) VALUES (1);

  CREATE TABLE recovery_codes (
    hash       TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    used_at    INTEGER
  );

  CREATE TABLE passkeys (
    id           TEXT PRIMARY KEY,
    public_key   BLOB NOT NULL,
    counter      INTEGER NOT NULL,
    transports   TEXT,
    name         TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER
  );

  CREATE TABLE sessions (
    id             TEXT PRIMARY KEY,
    created_at     INTEGER NOT NULL,
    last_seen_at   INTEGER NOT NULL,
    expires_at     INTEGER NOT NULL,
    ip             TEXT,
    user_agent     TEXT,
    method         TEXT NOT NULL,
    revoked_at     INTEGER,
    -- Step-up: a session that has just proved the password and a second factor may change configuration, secrets and
    -- servers until this time (milliseconds). NULL = not elevated.
    elevated_until INTEGER
  );

  CREATE TABLE login_failures (
    key TEXT NOT NULL,
    at  INTEGER NOT NULL
  );
  CREATE INDEX login_failures_key ON login_failures (key, at);

  -- Logins that passed the password and owe a second factor. The signed cookie names a row; the row counts the attempts, so a
  -- cookie sent again and again cannot try more codes than the row allows.
  CREATE TABLE pending_logins (
    id         TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0
  );

  -- Who did it is the operator unless actor says otherwise: "token:<name>" for a call made with an API token.
  CREATE TABLE audit_log (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    at     INTEGER NOT NULL,
    event  TEXT NOT NULL,
    detail TEXT,
    ip     TEXT,
    actor  TEXT
  );
  CREATE INDEX audit_log_at ON audit_log (at DESC);

  -- First-run setup in the browser. The operator's password hash when KEELSON_ADMIN_PASSWORD_HASH is not set (the variable
  -- always wins); no row = setup mode. The setup token is kept as its SHA-256 and deleted when used. The recovery step is the
  -- screen that follows setup (downloaded_at: the file was fetched; done_at: the step was closed).
  CREATE TABLE admin_password (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    hash       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE setup_token (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    token_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE setup_recovery (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    session_id    TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    downloaded_at INTEGER,
    done_at       INTEGER
  );

  -- A value encrypted with the master key, for the health check to decrypt when the database holds no other secret yet: the
  -- check then still proves the key is the one the data was written with. Written once, on the first healthy check.
  CREATE TABLE key_check (
    id        INTEGER PRIMARY KEY CHECK (id = 1),
    value_enc TEXT NOT NULL
  );

  -- API tokens for machines (/api/v1 and the MCP server on top of it). Only the SHA-256 is kept: the token is shown once.
  -- scope: read (every GET), deploy (also deployments, rollbacks, promotions, job runs) or config (also configuration and
  -- secrets). servers: a JSON list of server ids the token is limited to, NULL = all. An expiry is required. The name is
  -- unique among the tokens that are not revoked.
  CREATE TABLE api_tokens (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    prefix       TEXT NOT NULL,
    scope        TEXT NOT NULL CHECK (scope IN ('read', 'deploy', 'config')),
    servers      TEXT,
    created_at   INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL,
    last_used_at INTEGER,
    last_used_ip TEXT,
    revoked_at   INTEGER
  );
  CREATE UNIQUE INDEX api_tokens_active_name ON api_tokens (name COLLATE NOCASE) WHERE revoked_at IS NULL;

  -- When the operator last downloaded a copy of this database (Settings > Backup). The copy never contains the master key.
  CREATE TABLE dashboard_backup (
    id             INTEGER PRIMARY KEY CHECK (id = 1),
    last_backup_at INTEGER NOT NULL
  );

  -- "Connect GitHub" (the GitHub App manifest flow): one single-use state per attempt, kept as its SHA-256, bound to the
  -- session that started it and valid for ten minutes. Consuming it deletes the row, so a replay finds nothing.
  CREATE TABLE github_app_states (
    hash       TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  -- What each GitHub delivery did to each service. A delivery is claimed (pending) before any work, so two concurrent
  -- deliveries cannot both deploy; a deploy request that timed out has the outcome unknown (it may have started). run_key is
  -- the workflow run id and attempt of the signed body: a second delivery id for the same run is the same event.
  CREATE TABLE webhook_deliveries (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    delivery_id   TEXT NOT NULL,
    at            INTEGER NOT NULL,
    repo          TEXT NOT NULL,
    branch        TEXT NOT NULL,
    sha           TEXT NOT NULL,
    server_id     TEXT NOT NULL,
    project       TEXT NOT NULL,
    service       TEXT NOT NULL,
    env           TEXT NOT NULL,
    outcome       TEXT NOT NULL CHECK (outcome IN ('pending', 'deployed', 'skipped', 'failed', 'unknown')),
    detail        TEXT NOT NULL,
    deployment_id TEXT,
    run_key       TEXT,
    UNIQUE (delivery_id, server_id, project, service, env)
  );
  CREATE INDEX webhook_deliveries_ref ON webhook_deliveries (server_id, project, service, env, at DESC);
  CREATE INDEX webhook_deliveries_run ON webhook_deliveries (server_id, project, service, env, run_key);

  -- The library of connections (bots, webhooks, S3 destinations, GitHub, Cloudflare). fields_json holds what is not secret;
  -- secrets_enc the secret fields as JSON encrypted with the master key (lib/crypto.ts). scope 'agent' connections are pushed
  -- to the servers in assigned_servers_json (a JSON list of server ids); 'dashboard' ones never leave this database.
  CREATE TABLE connections (
    id                    TEXT PRIMARY KEY,
    name                  TEXT NOT NULL,
    type                  TEXT NOT NULL,
    scope                 TEXT NOT NULL CHECK (scope IN ('agent', 'dashboard')),
    fields_json           TEXT NOT NULL DEFAULT '{}',
    secrets_enc           TEXT,
    assigned_servers_json TEXT NOT NULL DEFAULT '[]',
    last_test_json        TEXT,
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL,
    UNIQUE (type, name)
  );
  `,
  `
  -- The notifications bell. One operator, several machines: what has been seen lives here, not in a browser. seen_at is the
  -- cursor (everything at or before it is read); inbox_read holds items read one by one after it, inbox_dismissed the setup
  -- suggestions put away. inbox_episodes remembers when a standing condition (a service down, an agent that does not
  -- answer, a proxy that drifted) began and ended, which the agents do not say: the items themselves are derived.
  CREATE TABLE inbox_state (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    seen_at INTEGER NOT NULL
  );

  CREATE TABLE inbox_read (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL
  );

  CREATE TABLE inbox_dismissed (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL
  );

  CREATE TABLE inbox_episodes (
    id          TEXT PRIMARY KEY,
    key         TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('service', 'agent', 'proxy')),
    server_id   TEXT NOT NULL,
    server_name TEXT NOT NULL,
    subject     TEXT NOT NULL,
    state       TEXT NOT NULL,
    detail      TEXT NOT NULL,
    at          INTEGER NOT NULL,
    resolved_at INTEGER
  );
  CREATE INDEX inbox_episodes_open ON inbox_episodes (key) WHERE resolved_at IS NULL;
  `,
  `
  -- A deployment of a commit whose service builds on another server (build.on): built there, the image moved here, then
  -- deployed by the agent that serves it. One row per attempt, advanced by the worker of lib/handoff.ts; every state can be
  -- run again after a restart. Names are kept as they were when it began (a server may be renamed or removed later). Only one
  -- handoff of a service of a server is in flight at a time (the partial index).
  CREATE TABLE handoffs (
    id                    TEXT PRIMARY KEY,
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL,
    serving_server_id     TEXT NOT NULL,
    serving_server_name   TEXT NOT NULL,
    builder_server_id     TEXT NOT NULL,
    builder_server_name   TEXT NOT NULL,
    project               TEXT NOT NULL,
    service               TEXT NOT NULL,
    env                   TEXT NOT NULL,
    sha                   TEXT NOT NULL,
    branch                TEXT,
    committed_at          TEXT,
    trigger               TEXT NOT NULL,
    actor                 TEXT NOT NULL,
    -- The Idempotency-Key of the request that began it: the same request again is answered with this handoff.
    request_key           TEXT,
    builder_deployment_id TEXT,
    serving_deployment_id TEXT,
    -- The image reference the builder's deployment ended with.
    version               TEXT,
    status                TEXT NOT NULL CHECK (status IN ('building', 'transferring', 'deploying', 'done', 'failed', 'cancelled')),
    error                 TEXT
  );
  CREATE UNIQUE INDEX handoffs_in_flight ON handoffs (serving_server_id, project, service, env) WHERE status IN ('building', 'transferring', 'deploying');
  CREATE INDEX handoffs_service ON handoffs (serving_server_id, project, service, env, created_at DESC);
  `,
  `
  -- What a handoff did, line by line, for the page of its pipeline: the build asked for, the image going across (its size, its
  -- checksum, how far it got, how fast), the deployment asked of the serving server, and why it stopped. Gone with its handoff.
  CREATE TABLE handoff_events (
    handoff_id TEXT NOT NULL REFERENCES handoffs(id) ON DELETE CASCADE,
    seq        INTEGER NOT NULL,
    at         INTEGER NOT NULL,
    phase      TEXT NOT NULL CHECK (phase IN ('build', 'transfer', 'deploy')),
    level      TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
    message    TEXT NOT NULL,
    PRIMARY KEY (handoff_id, seq)
  );
  `,
  `
  -- What the operator put aside in "Needs attention" (lib/attention-aside-core.ts): the item as it was then, so that one that
  -- got worse shows again. until: when it shows again (milliseconds), NULL = when it changes.
  CREATE TABLE attention_aside (
    item_id  TEXT PRIMARY KEY,
    severity TEXT NOT NULL CHECK (severity IN ('critical', 'warning', 'info')),
    since    TEXT,
    until    INTEGER
  );
  `,
  `
  -- The new credentials of a server whose rotation is not over (lib/rotation.ts): written before the agent is asked to take
  -- them, so that no crash can leave the agent accepting something this dashboard does not hold. The server's own row keeps
  -- the old ones until the agent confirmed. The secrets are encrypted like the server's; of a relay credential only the
  -- SHA-256, as for the current one.
  CREATE TABLE server_rotations (
    server_id             TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
    rotation_id           TEXT NOT NULL,
    created_at            INTEGER NOT NULL,
    token_enc             TEXT NOT NULL,
    deploy_secret_enc     TEXT NOT NULL,
    client_key_enc        TEXT,
    client_cert           TEXT,
    relay_credential_hash TEXT UNIQUE
  );
  `,
  `
  -- The public status pages (lib/status-page-core.ts): the address, what the operator wrote, and the services shown, a JSON
  -- list of {server, project, service, env, label} of which visitors only ever see the label.
  CREATE TABLE status_pages (
    slug       TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    message    TEXT NOT NULL,
    components TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,
  `
  -- The servers that do not answer (lib/server-watch.ts): since when (milliseconds), and the server whose channels were told.
  CREATE TABLE server_outages (
    server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
    since     INTEGER NOT NULL,
    told_by   TEXT
  );
  `,
  `
  -- projects: a JSON list of project names the token is limited to (lib/api-token-projects.ts), NULL = all.
  ALTER TABLE api_tokens ADD COLUMN projects TEXT;
  `,
  `
  -- The copies of this database that a server keeps (Settings > Backup). name tells them from those of another dashboard.
  CREATE TABLE auto_backup (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    name        TEXT NOT NULL,
    server_id   TEXT REFERENCES servers(id) ON DELETE SET NULL,
    every_hours INTEGER NOT NULL,
    keep        INTEGER NOT NULL,
    last_run_at INTEGER,
    last_error  TEXT,
    last_ok_at  INTEGER,
    last_key    TEXT,
    last_size   INTEGER,
    off_server  INTEGER
  );
  `,
  `
  -- Accounts (lib/accounts.ts). The operator of before is the account "owner": its password stays where it was
  -- (KEELSON_ADMIN_PASSWORD_HASH or admin_password), and what it had (factors, sessions) becomes its own.
  -- projects: a JSON list the account is held to, NULL = all. email joins an account to who the identity provider says signs in.
  CREATE TABLE accounts (
    id            TEXT PRIMARY KEY,
    login         TEXT NOT NULL COLLATE NOCASE UNIQUE,
    name          TEXT NOT NULL,
    email         TEXT COLLATE NOCASE UNIQUE,
    role          TEXT NOT NULL CHECK (role IN ('read', 'deploy', 'admin')),
    projects      TEXT,
    password_hash TEXT,
    sso_issuer    TEXT,
    sso_subject   TEXT,
    created_at    INTEGER NOT NULL,
    disabled_at   INTEGER,
    last_login_at INTEGER,
    UNIQUE (sso_issuer, sso_subject),
    CHECK (id <> 'owner' OR (role = 'admin' AND projects IS NULL AND disabled_at IS NULL AND password_hash IS NULL))
  );
  INSERT INTO accounts (id, login, name, role, created_at) VALUES ('owner', 'owner', 'Owner', 'admin', CAST(strftime('%s', 'now') AS INTEGER) * 1000);

  -- The single-use link that sets an account's password: only the hash of its token.
  CREATE TABLE account_links (
    account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE account_factors (
    account_id        TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    totp_secret_enc   TEXT,
    totp_confirmed_at INTEGER,
    totp_last_step    INTEGER NOT NULL DEFAULT -1
  );
  INSERT INTO account_factors (account_id, totp_secret_enc, totp_confirmed_at, totp_last_step)
    SELECT 'owner', totp_secret_enc, totp_confirmed_at, totp_last_step FROM auth_factor WHERE id = 1;
  DROP TABLE auth_factor;

  -- What belonged to the one operator now says whose it is. Built again rather than altered: a column that refers to another
  -- table cannot be added without allowing NULL, and a session of nobody must not exist.
  CREATE TABLE recovery_codes_new (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    hash       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    used_at    INTEGER,
    PRIMARY KEY (account_id, hash)
  );
  INSERT INTO recovery_codes_new (account_id, hash, created_at, used_at) SELECT 'owner', hash, created_at, used_at FROM recovery_codes;
  DROP TABLE recovery_codes;
  ALTER TABLE recovery_codes_new RENAME TO recovery_codes;
  CREATE TABLE passkeys_new (
    id           TEXT PRIMARY KEY,
    account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    public_key   BLOB NOT NULL,
    counter      INTEGER NOT NULL,
    transports   TEXT,
    name         TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER
  );
  INSERT INTO passkeys_new (account_id, id, public_key, counter, transports, name, created_at, last_used_at) SELECT 'owner', id, public_key, counter, transports, name, created_at, last_used_at FROM passkeys;
  DROP TABLE passkeys;
  ALTER TABLE passkeys_new RENAME TO passkeys;
  CREATE TABLE sessions_new (
    id             TEXT PRIMARY KEY,
    account_id     TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at     INTEGER NOT NULL,
    last_seen_at   INTEGER NOT NULL,
    expires_at     INTEGER NOT NULL,
    ip             TEXT,
    user_agent     TEXT,
    method         TEXT NOT NULL,
    revoked_at     INTEGER,
    elevated_until INTEGER
  );
  INSERT INTO sessions_new (account_id, id, created_at, last_seen_at, expires_at, ip, user_agent, method, revoked_at, elevated_until) SELECT 'owner', id, created_at, last_seen_at, expires_at, ip, user_agent, method, revoked_at, elevated_until FROM sessions;
  DROP TABLE sessions;
  ALTER TABLE sessions_new RENAME TO sessions;
  CREATE INDEX sessions_account ON sessions (account_id);
  CREATE TABLE pending_logins_new (
    id         TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO pending_logins_new (account_id, id, expires_at, attempts) SELECT 'owner', id, expires_at, attempts FROM pending_logins;
  DROP TABLE pending_logins;
  ALTER TABLE pending_logins_new RENAME TO pending_logins;

  -- Each account has its own bell.
  CREATE TABLE inbox_state_new (
    account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    seen_at    INTEGER NOT NULL
  );
  INSERT INTO inbox_state_new (account_id, seen_at) SELECT 'owner', seen_at FROM inbox_state;
  DROP TABLE inbox_state;
  ALTER TABLE inbox_state_new RENAME TO inbox_state;
  CREATE TABLE inbox_read_new (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id         TEXT NOT NULL,
    at         INTEGER NOT NULL,
    PRIMARY KEY (account_id, id)
  );
  INSERT INTO inbox_read_new (account_id, id, at) SELECT 'owner', id, at FROM inbox_read;
  DROP TABLE inbox_read;
  ALTER TABLE inbox_read_new RENAME TO inbox_read;
  CREATE TABLE inbox_dismissed_new (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id         TEXT NOT NULL,
    at         INTEGER NOT NULL,
    PRIMARY KEY (account_id, id)
  );
  INSERT INTO inbox_dismissed_new (account_id, id, at) SELECT 'owner', id, at FROM inbox_dismissed;
  DROP TABLE inbox_dismissed;
  ALTER TABLE inbox_dismissed_new RENAME TO inbox_dismissed;
  `,
  // The identity provider members may sign in with (OpenID Connect): one at most.
  `
  CREATE TABLE sso_provider (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    name        TEXT NOT NULL,
    issuer      TEXT NOT NULL,
    client_id   TEXT NOT NULL,
    secret_enc  TEXT NOT NULL,
    only        INTEGER NOT NULL DEFAULT 0,
    trust_email INTEGER NOT NULL DEFAULT 0,
    updated_at  INTEGER NOT NULL
  );
  `,
  // A handoff may wait for the one before it (status 'waiting', one per service): the CHECK of the table is part of it, so the
  // table is made again. Its log would go with it (ON DELETE CASCADE), hence the copy.
  `
  CREATE TABLE handoffs_new (
    id                    TEXT PRIMARY KEY,
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL,
    serving_server_id     TEXT NOT NULL,
    serving_server_name   TEXT NOT NULL,
    builder_server_id     TEXT NOT NULL,
    builder_server_name   TEXT NOT NULL,
    project               TEXT NOT NULL,
    service               TEXT NOT NULL,
    env                   TEXT NOT NULL,
    sha                   TEXT NOT NULL,
    branch                TEXT,
    committed_at          TEXT,
    trigger               TEXT NOT NULL,
    actor                 TEXT NOT NULL,
    request_key           TEXT,
    builder_deployment_id TEXT,
    serving_deployment_id TEXT,
    version               TEXT,
    status                TEXT NOT NULL CHECK (status IN ('waiting', 'building', 'transferring', 'deploying', 'done', 'failed', 'cancelled')),
    error                 TEXT
  );
  INSERT INTO handoffs_new (id, created_at, updated_at, serving_server_id, serving_server_name, builder_server_id, builder_server_name, project, service, env, sha, branch, committed_at, trigger, actor, request_key, builder_deployment_id, serving_deployment_id, version, status, error)
    SELECT id, created_at, updated_at, serving_server_id, serving_server_name, builder_server_id, builder_server_name, project, service, env, sha, branch, committed_at, trigger, actor, request_key, builder_deployment_id, serving_deployment_id, version, status, error FROM handoffs;
  CREATE TABLE handoff_events_kept AS SELECT handoff_id, seq, at, phase, level, message FROM handoff_events;
  DROP TABLE handoffs;
  ALTER TABLE handoffs_new RENAME TO handoffs;
  CREATE UNIQUE INDEX handoffs_in_flight ON handoffs (serving_server_id, project, service, env) WHERE status IN ('building', 'transferring', 'deploying');
  CREATE UNIQUE INDEX handoffs_waiting ON handoffs (serving_server_id, project, service, env) WHERE status = 'waiting';
  CREATE INDEX handoffs_service ON handoffs (serving_server_id, project, service, env, created_at DESC);
  INSERT INTO handoff_events (handoff_id, seq, at, phase, level, message) SELECT handoff_id, seq, at, phase, level, message FROM handoff_events_kept;
  DROP TABLE handoff_events_kept;
  `,
  // What a commit is called (lib/commit-info.ts): the title people know a change by. Written by the pushes GitHub tells of and
  // by what was asked of GitHub; a commit never changes, so a row is never wrong, only absent.
  `
  CREATE TABLE commits (
    repo   TEXT NOT NULL COLLATE NOCASE,
    sha    TEXT NOT NULL,
    title  TEXT NOT NULL,
    author TEXT NOT NULL,
    at     TEXT NOT NULL,
    seen   INTEGER NOT NULL,
    PRIMARY KEY (repo, sha)
  );
  -- When each account last had the console before it: at is the latest look, before_at the one before that visit began.
  CREATE TABLE console_visits (
    account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    at         INTEGER NOT NULL,
    before_at  INTEGER
  );
  `,
  `
  -- The last visit of each site from outside its server (lib/site-watch.ts), times in milliseconds. checked_from: the name of
  -- the server that visited, NULL = this dashboard. up_at: the last time it worked, NULL = never. told_by: the server whose
  -- channels were told of the outage, '' = the site's own, whose settings leave it out.
  CREATE TABLE site_checks (
    server_id     TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    host          TEXT NOT NULL,
    project       TEXT,
    service       TEXT,
    env           TEXT,
    outcome       TEXT NOT NULL,
    status        INTEGER,
    duration_ms   INTEGER,
    checked_at    INTEGER NOT NULL,
    checked_from  TEXT,
    up_at         INTEGER,
    failing_since INTEGER,
    down          INTEGER NOT NULL DEFAULT 0,
    told_by       TEXT,
    PRIMARY KEY (server_id, host)
  );
  -- When visitors did not get a site, for the status pages.
  CREATE TABLE site_outages (
    server_id  TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    host       TEXT NOT NULL,
    project    TEXT,
    service    TEXT,
    env        TEXT,
    started_at INTEGER NOT NULL,
    ended_at   INTEGER,
    PRIMARY KEY (server_id, host, started_at)
  );
  `,
  `
  -- The charts each account put on its monitoring page (lib/monitoring-core.ts), as JSON; no row = the page as it comes.
  CREATE TABLE monitoring_boards (
    account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    widgets    TEXT NOT NULL
  );
  `,
  `
  -- The previews whose pull request is still to be told how they went (lib/preview-status.ts); a row goes once it is told.
  -- deployment_ids: a JSON list, NULL = the server refused the request. told: "deploying" is already said.
  CREATE TABLE preview_statuses (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id      TEXT NOT NULL,
    project        TEXT NOT NULL,
    name           TEXT NOT NULL,
    repo           TEXT NOT NULL,
    sha            TEXT NOT NULL,
    domain         TEXT,
    deployment_ids TEXT,
    told           INTEGER NOT NULL DEFAULT 0,
    created_at     INTEGER NOT NULL,
    UNIQUE (server_id, project, name, sha)
  );
  `,
];

/** The schema version this code creates and expects (the number of migrations). */
export const SCHEMA_VERSION = migrations.length;

/** How many copies taken before a schema upgrade are kept next to the database. */
const UPGRADE_COPIES_KEPT = 3;
const UPGRADE_COPY_MARK = ".before-upgrade-from-v";

/**
 * A consistent copy of a database that is about to change shape, `<file>.before-upgrade-from-v<N>`: a schema upgrade is
 * forward-only and an older dashboard refuses a newer schema, so this is what going back to the previous version restores.
 * Best effort: a full disk or an unwritable directory is a warning, not a reason to stop an upgrade that would otherwise
 * work. Only the newest few copies are kept.
 */
function copyBeforeUpgrade(db: DatabaseSync, file: string, version: number): void {
  if (file === "" || file === ":memory:" || file.startsWith("file:")) return;
  const copy = `${file}${UPGRADE_COPY_MARK}${version}`;
  try {
    rmSync(copy, { force: true });
    // VACUUM INTO needs a target that does not exist or is empty: created private first, so the copy never has wider rights.
    writeFileSync(copy, "", { mode: 0o600 });
    chmodSync(copy, 0o600);
    db.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`);
  } catch (err) {
    try {
      rmSync(copy, { force: true });
    } catch {
      // not a file of ours (a directory stands where the copy goes): left as it is
    }
    console.warn(`could not copy the database before upgrading it (${(err as Error).message}): going on without`);
    return;
  }
  try {
    const dir = path.dirname(file);
    const prefix = `${path.basename(file)}${UPGRADE_COPY_MARK}`;
    const copies = readdirSync(dir)
      .filter((name) => name.startsWith(prefix))
      .map((name) => ({ name, at: statSync(path.join(dir, name)).mtimeMs, from: Number(name.slice(prefix.length)) || 0 }))
      .sort((a, b) => b.at - a.at || b.from - a.from);
    for (const old of copies.slice(UPGRADE_COPIES_KEPT)) rmSync(path.join(dir, old.name), { force: true });
  } catch (err) {
    console.warn(`could not remove old copies of the database: ${(err as Error).message}`);
  }
}

function migrate(db: DatabaseSync, file: string, steps: readonly string[]): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  let version = row.user_version;
  if (version > steps.length) {
    throw new Error(
      `database schema version ${version} is newer than this dashboard supports: restore the copy taken before the update (Settings > Backup) or run the newer version`,
    );
  }
  // A database that has data and is about to change shape is copied first.
  if (version > 0 && version < steps.length) copyBeforeUpgrade(db, file, version);
  for (; version < steps.length; version++) {
    db.exec("BEGIN");
    try {
      db.exec(steps[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`); // PRAGMA takes no bound parameters
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw new Error(`migrate schema to version ${version + 1}: ${(err as Error).message}`);
    }
  }
}

/**
 * Opens a database file and brings it to the current schema. `steps` is the list of migrations, the dashboard's own unless a
 * test brings a longer history to exercise the copy taken before an upgrade.
 */
export function openDatabase(file: string, steps: readonly string[] = migrations): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db, file, steps);
  return db;
}

// One connection per process, kept across dev hot reloads.
const holder = globalThis as unknown as { keelsonDb?: DatabaseSync };

/** The directory that holds dashboard.db, created private on first use. */
export function dataDir(): string {
  // The data directory is chosen at run time: tell Turbopack not to trace the project for it.
  const dir = path.resolve(/* turbopackIgnore: true */ process.env.KEELSON_DASHBOARD_DATA_DIR ?? "./data");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function db(): DatabaseSync {
  if (!holder.keelsonDb) holder.keelsonDb = openDatabase(path.join(dataDir(), "dashboard.db"));
  return holder.keelsonDb;
}
