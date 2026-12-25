import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { revokeAccess } from "@/lib/revoke-core";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-revoke-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;

// Imported after the data dir is set: the database opens lazily on first use.
const store = await import("@/lib/auth/store");
const tokens = await import("@/lib/api-tokens");
const relay = await import("@/lib/relay");
const accounts = await import("@/lib/accounts");
const { db } = await import("@/lib/db");

beforeEach(() => {
  for (const table of ["sessions", "pending_logins", "api_tokens", "relay_codes", "audit_log"]) db().exec(`DELETE FROM ${table}`);
  db().exec("DELETE FROM accounts WHERE id <> 'owner'");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function access() {
  const session = () => store.createSessionRecord({ account: "owner", method: "password" }).id;
  const [mine, theirs] = [session(), session()];
  const { token } = tokens.createApiToken({ name: "ci", scope: "deploy", servers: null, projects: null, days: 30 });
  const login = store.createPendingLogin("owner", 60_000);
  const used = relay.createRelayCode("https://dash.example.com");
  relay.consumeRelayCode(used.code);
  const unused = relay.createRelayCode("https://dash.example.com");
  accounts.issueLink(accounts.createAccount({ login: "alice", name: "Alice", email: null, role: "read", projects: null }).id);
  return { mine, theirs, token, login, unused: unused.code };
}

describe("revoking all access", () => {
  it("keeps only the session that asked, and nothing else that was handed out", () => {
    const a = access();
    expect(revokeAccess(db(), { keepSessionId: a.mine, origin: "test" })).toEqual({ sessions: 1, tokens: 1, logins: 1, codes: 1, links: 1 });
    expect(store.liveSession(a.mine)).not.toBeNull();
    expect(store.liveSession(a.theirs)).toBeNull();
    expect(store.sessionStands(a.theirs)).toBe(false);
    expect(tokens.findApiToken(a.token)?.revokedAt).not.toBeNull();
    expect(store.pendingLoginAccount(a.login)).toBeNull();
    expect(relay.consumeRelayCode(a.unused)).toBe(false);
    expect(store.recentAudit().map((e) => e.event).sort()).toEqual(["access_codes_dropped", "access_links_dropped", "access_logins_dropped", "access_sessions_revoked", "access_tokens_revoked"]);
  });

  it("works from the command line while the database is open, and keeps no session", () => {
    const a = access();
    const run = (...args: string[]) => execFileSync(process.execPath, ["scripts/revoke-access.ts", ...args], { env: { ...process.env, KEELSON_DASHBOARD_DATA_DIR: dir }, stdio: "pipe" }).toString();
    // Not without being told to, and a pipe cannot type the word.
    expect(() => run()).toThrow();
    expect(store.liveSession(a.mine)).not.toBeNull();

    expect(run("--yes")).toContain("2 sessions signed out");
    expect(store.liveSession(a.mine)).toBeNull();
    expect(tokens.findApiToken(a.token)?.revokedAt).not.toBeNull();
  });
});
