import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SCHEMA_VERSION, openDatabase } from "@/lib/db";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-db-schema-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const open = () => openDatabase(path.join(dir, `${Math.random()}.db`));
const tables = (db: ReturnType<typeof open>) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
const columns = (db: ReturnType<typeof open>, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((r) => r.name);

describe("the schema of the v2 model", () => {
  it("is the v2 schema plus the notifications, the handoffs, the handoff log, the items put aside, the rotations, the status pages, the outages, the accounts and the identity provider migrations, applied at once to a new database", () => {
    const db = open();
    expect(SCHEMA_VERSION).toBe(12);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 12 });
    db.close();
  });

  it("keeps the tables of the operator, the servers and their security, and drops the ones the model absorbed", () => {
    const db = open();
    expect(tables(db)).toEqual([
      "account_factors",
      "account_links",
      "accounts",
      "admin_password",
      "api_tokens",
      "attention_aside",
      "audit_log",
      "auto_backup",
      "connections",
      "dashboard_backup",
      "github_app_states",
      "handoff_events",
      "handoffs",
      "inbox_dismissed",
      "inbox_episodes",
      "inbox_read",
      "inbox_state",
      "key_check",
      "login_failures",
      "passkeys",
      "pending_logins",
      "recovery_codes",
      "relay_codes",
      "server_outages",
      "server_rotations",
      "servers",
      "sessions",
      "setup_recovery",
      "setup_token",
      "sso_provider",
      "status_pages",
      "webhook_deliveries",
    ]);
    db.close();
  });

  it("names a delivery's service by project, service and environment, and a server's domain by services", () => {
    const db = open();
    expect(columns(db, "webhook_deliveries")).toEqual(expect.arrayContaining(["project", "service", "env", "run_key"]));
    expect(columns(db, "webhook_deliveries")).not.toContain("app");
    expect(columns(db, "servers")).toContain("services_domain");
    expect(columns(db, "servers")).not.toContain("apps_domain");
    db.close();
  });

  it("has the library of connections, with the secrets in one encrypted column and a name that is unique per type", () => {
    const db = open();
    expect(columns(db, "connections")).toEqual(["id", "name", "type", "scope", "fields_json", "secrets_enc", "assigned_servers_json", "last_test_json", "created_at", "updated_at"]);
    const insert = db.prepare("INSERT INTO connections (id, name, type, scope, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)");
    insert.run("c1", "ops", "telegram", "agent");
    insert.run("c2", "ops", "webhook", "agent");
    expect(() => insert.run("c3", "ops", "telegram", "agent")).toThrow(/UNIQUE/);
    expect(() => insert.run("c4", "x", "github", "elsewhere")).toThrow(/CHECK/);
    expect(db.prepare("SELECT fields_json, assigned_servers_json FROM connections WHERE id = 'c1'").get()).toEqual({ fields_json: "{}", assigned_servers_json: "[]" });
    db.close();
  });

  it("lets an API token have the config scope, and refuses another", () => {
    const db = open();
    const insert = db.prepare("INSERT INTO api_tokens (id, name, token_hash, prefix, scope, created_at, expires_at) VALUES (?, ?, ?, 'p', ?, 1, 2)");
    insert.run("t1", "a", "h1", "config");
    expect(() => insert.run("t2", "b", "h2", "root")).toThrow(/CHECK/);
    db.close();
  });

  it("deduplicates a delivery per service, and refuses an outcome it does not know", () => {
    const db = open();
    const insert = db.prepare("INSERT INTO webhook_deliveries (delivery_id, at, repo, branch, sha, server_id, project, service, env, outcome, detail) VALUES ('d', 1, 'r', 'b', 's', 'srv', ?, ?, ?, ?, '')");
    insert.run("shop", "web", "production", "pending");
    expect(() => insert.run("shop", "web", "production", "deployed")).toThrow(/UNIQUE/);
    insert.run("shop", "web", "staging", "deployed");
    expect(() => insert.run("shop", "web", "pr-1", "exploded")).toThrow(/CHECK/);
    db.close();
  });
});
