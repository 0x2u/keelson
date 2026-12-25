import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { LINK_TTL_MS, accessOf, actorOfAccount, checkAccount, passwordError, type AccountInput, type AccountValues } from "@/lib/accounts-core";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-accounts-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
process.env.KEELSON_DASHBOARD_KEY = "ab".repeat(32);

const { db, migrations, openDatabase } = await import("@/lib/db");
const accounts = await import("@/lib/accounts");
const store = await import("@/lib/auth/store");

afterAll(() => {
  db().close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => db().exec("DELETE FROM accounts WHERE id <> 'owner'; DELETE FROM sessions"));

const values = (over: Partial<AccountValues> = {}): AccountValues => ({ login: "alice", name: "Alice", email: "alice@example.com", role: "deploy", projects: null, ...over });
const input = (over: Partial<AccountInput> = {}): AccountInput => ({ login: "alice", name: "Alice", email: "", role: "read", projects: null, ...over });
const session = (account: string) => store.createSessionRecord({ account, ip: "192.0.2.1", userAgent: "test", method: "password" }).id;

describe("what an account may do", () => {
  it("is an admin's thing unless it was opened, and a server's thing unless it names a project", () => {
    const [viewer, deployer, admin] = (["read", "deploy", "admin"] as const).map((role) => ({ role, projects: null }));
    expect([viewer, deployer, admin].map((a) => accessOf(a, {}))).toEqual(["role", "role", "ok"]);
    expect([viewer, deployer, admin].map((a) => accessOf(a, { role: "deploy" }))).toEqual(["role", "ok", "ok"]);
    const held = { role: "deploy" as const, projects: ["shop"] };
    expect(accessOf(held, { role: "deploy", project: "shop" })).toBe("ok");
    expect(accessOf(held, { role: "deploy", project: "blog" })).toBe("project");
    expect(accessOf(held, { role: "read" })).toBe("project");
    expect(accessOf(held, { role: "read", project: "any" })).toBe("ok");
    expect(accessOf({ role: "read", projects: [] }, { role: "read", project: "shop" })).toBe("project");
  });
});

describe("the form of an account", () => {
  it("cleans what it takes", () => {
    expect(checkAccount(input({ login: " Alice ", name: " ", email: " A@Example.com ", projects: ["b", "a", "b", " "] }))).toEqual({
      ok: true,
      value: { login: "alice", name: "alice", email: "a@example.com", role: "read", projects: ["a", "b"] },
    });
  });

  it.each([
    [{ login: "owner" }, "login"],
    [{ login: "dashboard" }, "login"],
    [{ login: "token:ci" }, "login"],
    [{ login: "" }, "login"],
    [{ name: "two\nlines" }, "name"],
    [{ email: "not an address" }, "email"],
    [{ role: "root" }, "role"],
    [{ projects: [] }, "projects"],
    [{ role: "admin", projects: ["shop"] }, "projects"],
  ])("refuses %j", (over, field) => {
    const checked = checkAccount(input(over));
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(Object.keys(checked.errors)).toEqual([field]);
  });

  it("asks for a password long enough, typed twice", () => {
    expect(passwordError("short", "short")).toHaveProperty("password");
    expect(passwordError("long enough 12", "long enough 13")).toHaveProperty("confirm");
    expect(passwordError("long enough 12", "long enough 12")).toBeNull();
  });
});

describe("the accounts", () => {
  it("start with the owner alone, who cannot be lowered, disabled, removed or given a link", () => {
    expect(accounts.listAccounts().map((a) => [a.id, a.role])).toEqual([["owner", "admin"]]);
    expect(accounts.hasMembers()).toBe(false);
    expect(accounts.updateAccount("owner", values({ role: "read" }))).toBe(false);
    expect(accounts.setAccountDisabled("owner", true)).toBe(false);
    expect(accounts.deleteAccount("owner")).toBe(false);
    expect(accounts.clearFactors("owner")).toBe(false);
    expect(() => accounts.issueLink("owner")).toThrow();
    expect(accounts.activeAccount("owner")).toMatchObject({ role: "admin", projects: null });
    expect(actorOfAccount(accounts.getAccount("owner")!)).toBeUndefined();
  });

  it("refuse a username or an address someone has, whatever its case, but not one's own", () => {
    const alice = accounts.createAccount(values());
    expect(() => accounts.createAccount(values({ login: "ALICE", email: null }))).toThrow(accounts.TakenError);
    expect(() => accounts.createAccount(values({ login: "bob", email: "Alice@example.com" }))).toThrow(/address/);
    expect(accounts.updateAccount(alice.id, values({ role: "read" }))).toBe(true);
    const bob = accounts.createAccount(values({ login: "bob", email: null }));
    expect(() => accounts.updateAccount(bob.id, values())).toThrow(accounts.TakenError);
  });

  it("limit to nothing when the list of projects cannot be read", () => {
    const alice = accounts.createAccount(values({ projects: ["shop"] }));
    db().prepare("UPDATE accounts SET projects = '{broken' WHERE id = ?").run(alice.id);
    expect(accounts.getAccount(alice.id)?.projects).toEqual([]);
  });

  it("end every session of one that is disabled, and only its own", () => {
    const alice = accounts.createAccount(values());
    const [hers, mine] = [session(alice.id), session("owner")];
    accounts.issueLink(alice.id);
    expect(accounts.setAccountDisabled(alice.id, true)).toBe(true);
    expect(store.liveSession(hers)).toBeNull();
    expect(store.sessionStands(hers)).toBe(false);
    expect(store.liveSession(mine)).not.toBeNull();
    expect(accounts.activeAccount(alice.id)).toBeNull();
    expect(accounts.openLinks().size).toBe(0);
    // Enabled again, what was open before stays closed.
    accounts.setAccountDisabled(alice.id, false);
    expect(store.liveSession(hers)).toBeNull();
  });

  it("take the sessions and factors with one that is removed", () => {
    const alice = accounts.createAccount(values());
    const hers = session(alice.id);
    store.regenerateRecoveryCodes(alice.id);
    expect(accounts.deleteAccount(alice.id)).toBe(true);
    expect(store.liveSession(hers)).toBeNull();
    expect(db().prepare("SELECT COUNT(*) AS n FROM recovery_codes WHERE account_id = ?").get(alice.id)).toEqual({ n: 0 });
  });
});

describe("the link that sets a password", () => {
  it("works once, and ends the sessions the old password opened", () => {
    const alice = accounts.createAccount(values());
    const token = accounts.issueLink(alice.id);
    expect(JSON.stringify(db().prepare("SELECT * FROM account_links").all())).not.toContain(token);
    const old = session(alice.id);
    expect(accounts.accountOfLink(token)?.login).toBe("alice");
    expect(accounts.setPasswordByLink(token, "hash-1")?.id).toBe(alice.id);
    expect(accounts.passwordHashOf(alice.id)).toBe("hash-1");
    expect(store.liveSession(old)).toBeNull();
    expect(accounts.setPasswordByLink(token, "hash-2")).toBeNull();
    expect(accounts.passwordHashOf(alice.id)).toBe("hash-1");
  });

  it("stops working when it is replaced, late, or for an account that was disabled", () => {
    const alice = accounts.createAccount(values());
    const first = accounts.issueLink(alice.id, 1000);
    const second = accounts.issueLink(alice.id, 2000);
    expect(accounts.accountOfLink(first, 2001)).toBeNull();
    expect(accounts.accountOfLink(second, 2001)?.id).toBe(alice.id);
    expect(accounts.setPasswordByLink(second, "h", 2000 + LINK_TTL_MS)).toBeNull();
    const third = accounts.issueLink(alice.id);
    accounts.setAccountDisabled(alice.id, true);
    expect(accounts.setPasswordByLink(third, "h")).toBeNull();
  });

  it("changing a password from inside keeps the session that asked", () => {
    const alice = accounts.createAccount(values());
    const [here, elsewhere] = [session(alice.id), session(alice.id)];
    expect(accounts.changePassword(alice.id, "h", here)).toBe(true);
    expect(store.liveSession(here)).not.toBeNull();
    expect(store.liveSession(elsewhere)).toBeNull();
    expect(accounts.changePassword("owner", "h", here)).toBe(false);
  });
});

describe("the upgrade of a dashboard with one operator", () => {
  it("makes what it had the owner's: the session, the authenticator, the passkey, the codes and the bell", () => {
    const file = path.join(dir, "before.db");
    const old = openDatabase(file, migrations.slice(0, 10));
    old.exec(`
      INSERT INTO auth_factor (id, totp_secret_enc, totp_confirmed_at, totp_last_step) VALUES (1, 'enc', 5, 9)
        ON CONFLICT (id) DO UPDATE SET totp_secret_enc = 'enc', totp_confirmed_at = 5, totp_last_step = 9;
      INSERT INTO recovery_codes (hash, created_at) VALUES ('h', 1);
      INSERT INTO passkeys (id, public_key, counter, name, created_at) VALUES ('pk', x'01', 3, 'Laptop', 1);
      INSERT INTO sessions (id, created_at, last_seen_at, expires_at, method) VALUES ('s', 1, 2, 3, 'passkey');
      INSERT INTO inbox_state (id, seen_at) VALUES (1, 42);
      INSERT INTO inbox_dismissed (id, at) VALUES ('setup:backup', 1);
    `);
    old.close();
    openDatabase(file).close();
    const now = new DatabaseSync(file);
    const all = (sql: string) => now.prepare(sql).all();
    expect(all("SELECT id, login, role, projects, password_hash FROM accounts")).toEqual([{ id: "owner", login: "owner", role: "admin", projects: null, password_hash: null }]);
    expect(all("SELECT * FROM account_factors")).toEqual([{ account_id: "owner", totp_secret_enc: "enc", totp_confirmed_at: 5, totp_last_step: 9 }]);
    expect(all("SELECT account_id, hash FROM recovery_codes")).toEqual([{ account_id: "owner", hash: "h" }]);
    expect(all("SELECT account_id, id, counter, name FROM passkeys")).toEqual([{ account_id: "owner", id: "pk", counter: 3, name: "Laptop" }]);
    expect(all("SELECT account_id, id, method FROM sessions")).toEqual([{ account_id: "owner", id: "s", method: "passkey" }]);
    expect(all("SELECT * FROM inbox_state")).toEqual([{ account_id: "owner", seen_at: 42 }]);
    expect(all("SELECT account_id, id FROM inbox_dismissed")).toEqual([{ account_id: "owner", id: "setup:backup" }]);
    expect(all("PRAGMA foreign_key_check")).toEqual([]);
    now.close();
  });
});
