import { Agent } from "undici";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentClient } from "@/lib/agent";
import { KEY_PROBLEM } from "@/lib/database-restore-core";
import type { OpAuditEntry, OpScope, OpsContext } from "@/lib/ops/context";
import { backupDatabase, cloneDatabase, exploreRows, restoreDatabase, restoreTest, restoreTestStatus, rotatePassword, verifyKey } from "@/lib/ops/databases";
import { updateDatabaseServer, upgradePostgres } from "@/lib/ops/postgres";
import { FakeAgent } from "./fake-agent";
import { ago, MIN, service } from "./fixtures";

const KEY = `AGE-SECRET-KEY-1${"Q".repeat(58)}`;
const OTHER_KEY = `AGE-SECRET-KEY-1${"P".repeat(58)}`;

const pool = new Agent();
let fake: FakeAgent;
let audits: OpAuditEntry[];

const info = { engine: "postgres", managed: true, has_password: true, host: "db", port: 5432, database: "shop", user: "shop", version: 16 };
const backups = { schedule: "0 3 * * *", timezone: "UTC", keep: 7, keep_days: 0, paused: false, destinations: ["local:/var/backups"], recipients: 1 };

beforeAll(async () => {
  fake = await FakeAgent.start();
  const shop = fake.state.projects[0];
  Object.assign(fake.find("shop", "db"), { database: { ...info, backups } });
  shop.services.push(
    service({ service: "replica", kind: "database", database: { ...info, database: "replica", backups } }),
    service({ service: "nobackup", kind: "database", database: { ...info, database: "nobackup" } }),
    service({ service: "external", kind: "database", database: { ...info, database: "external", managed: false, backups } }),
    service({ service: "legacy", kind: "database", database: { ...info, engine: "mysql", database: "legacy" } }),
  );
});
afterAll(async () => {
  await pool.close();
  await fake.close();
});
beforeEach(() => {
  fake.state.runs = [];
  fake.state.restoreTests = [];
  fake.state.acceptedKey = undefined;
  fake.state.backups = { "shop/db@production": [{ key: "shop/db-1.dump.age", name: "db-1.dump.age", size_bytes: 4_200_000, created_at: ago(60 * MIN) }] };
});
afterEach(() => {
  fake.requests.length = 0;
});

function ctx(over: { scope?: OpScope; actor?: string } = {}): OpsContext {
  audits = [];
  const actor = over.actor ?? "dashboard";
  return { agent: new AgentClient(fake.connection(), pool, actor), server: { id: "s1", name: "fake-1" }, actor, scope: over.scope ?? "config", audit: (e) => audits.push(e) };
}

const db = { project: "shop", service: "db", env: "production" };
const at = (service: string) => ({ ...db, service });

/** Nothing the operator pasted may reach the audit log: neither the key nor a refusal's text. */
const auditText = () => JSON.stringify(audits);

describe("backupDatabase", () => {
  it("backs up now, signed as the actor, and audits the run", async () => {
    const r = await backupDatabase(ctx({ scope: "deploy", actor: "token:ci" }), { ref: db });
    expect(r).toMatchObject({ ok: true, value: { id: "run-1", trigger: "manual", status: "succeeded" } });
    expect(fake.writes[0].path).toBe("/v2/services/shop%2Fdb%40production/backups");
    expect(audits).toEqual([{ event: "database_backup", detail: "fake-1: shop/db@production (run run-1)", actor: "token:ci" }]);
  });

  it("is refused to a credential that may only read", async () => {
    const r = await backupDatabase(ctx({ scope: "read" }), { ref: db });
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden", status: 403 } });
    expect(fake.writes).toEqual([]);
    expect(audits[0].event).toBe("database_backup_failed");
  });

  it("refuses a note that is too long, and brings back the agent's refusals", async () => {
    expect(await backupDatabase(ctx(), { ref: db, note: "x".repeat(501) })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await backupDatabase(ctx(), { ref: at("nobackup") })).toMatchObject({ ok: false, error: { code: "conflict", message: "the database has no backup section" } });
    expect(await backupDatabase(ctx(), { ref: at("web") })).toMatchObject({ ok: false, error: { code: "conflict", message: "this service is not a database" } });
    fake.state.runs = [{ ...db, id: "going", trigger: "schedule", status: "running", started_at: ago(MIN) }];
    expect(await backupDatabase(ctx(), { ref: db })).toMatchObject({ ok: false, error: { code: "busy" } });
  });
});

describe("restoreDatabase", () => {
  const request = { ref: db, backup: "shop/db-1.dump.age", identity: KEY };

  it("restores into a new database and audits it without the key", async () => {
    const r = await restoreDatabase(ctx({ scope: "deploy" }), { ...request, target: "shop_copy" });
    expect(r).toMatchObject({ ok: true, value: { target: "shop_copy" } });
    expect(JSON.parse(fake.writes[0].body)).toEqual({ backup: "shop/db-1.dump.age", identity: KEY, target: "shop_copy" });
    expect(audits).toEqual([{ event: "database_restore", detail: "fake-1: shop/db@production from shop/db-1.dump.age (into shop_copy, run run-1)", actor: "dashboard" }]);
    expect(auditText()).not.toContain(KEY);
  });

  it("takes the key out of a whole key file", async () => {
    const r = await restoreDatabase(ctx(), { ...request, identity: `# created: 2026-11-20\n# public key: age1abc\n${KEY}\n` });
    expect(r.ok).toBe(true);
    expect(JSON.parse(fake.writes[0].body).identity).toBe(KEY);
  });

  it("restores over the live database only with its name as the confirmation", async () => {
    const without = await restoreDatabase(ctx(), { ...request, target: "shop", overwrite: true });
    expect(without).toMatchObject({ ok: false, error: { code: "invalid", issues: [{ path: "confirm" }] } });
    expect(fake.writes).toEqual([]);
    const over = await restoreDatabase(ctx(), { ...request, target: "shop", overwrite: true, confirm: "shop" });
    expect(over).toMatchObject({ ok: true, value: { target: "shop" } });
    expect(JSON.parse(fake.writes[0].body)).toMatchObject({ overwrite: true, confirm: "shop" });
    expect(audits[0].detail).toContain("over the live database");
    // A managed database is called after its project and its service, with a dash: the agent is asked, and only it knows the name.
    await restoreDatabase(ctx(), { ...request, target: "shop-db", overwrite: true, confirm: "shop-db" });
    expect(JSON.parse(fake.writes[1].body)).toMatchObject({ target: "shop-db", confirm: "shop-db" });
    expect(await restoreDatabase(ctx(), { ...request, target: "shop-db" })).toMatchObject({ ok: false, error: { issues: [{ path: "target" }] } });
    const wrong = await restoreDatabase(ctx(), { ...request, target: "shop", overwrite: true, confirm: "Shop" });
    expect(wrong).toMatchObject({ ok: false, error: { code: "invalid" } });
  });

  it("refuses what is wrong before asking the agent, and never repeats what was pasted", async () => {
    const pasted = "my-secret-notes-not-a-key";
    const bad = await restoreDatabase(ctx(), { ...request, identity: pasted });
    expect(bad).toMatchObject({ ok: false, error: { code: "invalid", message: KEY_PROBLEM, issues: [{ path: "identity" }] } });
    expect(JSON.stringify(bad)).not.toContain(pasted);
    expect(auditText()).not.toContain(pasted);
    expect(await restoreDatabase(ctx(), { ...request, backup: " " })).toMatchObject({ ok: false, error: { issues: [{ path: "backup" }] } });
    expect(await restoreDatabase(ctx(), { ...request, target: "1bad-name" })).toMatchObject({ ok: false, error: { issues: [{ path: "target" }] } });
    expect(fake.writes).toEqual([]);
    expect(audits[0].event).toBe("database_restore_failed");
  });

  it("is refused to a credential that may only read, with no key in the log", async () => {
    expect(await restoreDatabase(ctx({ scope: "read" }), request)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(auditText()).not.toContain(KEY);
  });

  it("brings the agent's refusal back: an unknown backup", async () => {
    expect(await restoreDatabase(ctx(), { ...request, backup: "nope" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(auditText()).not.toContain(KEY);
  });
});

describe("restoreTest and restoreTestStatus", () => {
  it("starts a test of the newest backup and audits its id", async () => {
    const r = await restoreTest(ctx({ scope: "deploy" }), { ref: db, identity: KEY });
    expect(r).toMatchObject({ ok: true, value: { test_id: "test-1", backup: "shop/db-1.dump.age" } });
    expect(JSON.parse(fake.writes[0].body)).toEqual({ identity: KEY });
    expect(audits).toEqual([{ event: "database_restore_test", detail: "fake-1: shop/db@production (test test-1)", actor: "dashboard" }]);
    expect(auditText()).not.toContain(KEY);
  });

  it("refuses a malformed key and a credential that may only read", async () => {
    expect(await restoreTest(ctx(), { ref: db, identity: "nope" })).toMatchObject({ ok: false, error: { message: KEY_PROBLEM } });
    expect(await restoreTest(ctx({ scope: "read" }), { ref: db, identity: KEY })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(fake.writes).toEqual([]);
  });

  it("follows a test by its id, and says when the agent has no record of it", async () => {
    await restoreTest(ctx(), { ref: db, identity: KEY });
    const found = await restoreTestStatus(ctx({ scope: "read" }), { ref: db, testId: "test-1" });
    expect(found).toMatchObject({ ok: true, value: { id: "test-1", status: "passed", tables: [{ name: "orders" }] } });
    expect(await restoreTestStatus(ctx({ scope: "read" }), { ref: db, testId: "test-9" })).toMatchObject({ ok: false, error: { code: "not_found", status: 404 } });
    expect(audits).toEqual([]);
  });
});

describe("verifyKey", () => {
  it("answers that the key opens the backup, and audits that without the key", async () => {
    const r = await verifyKey(ctx({ scope: "deploy" }), { ref: db, identity: KEY });
    expect(r).toMatchObject({ ok: true, value: { ok: true, backup: "shop/db-1.dump.age" } });
    expect(audits).toEqual([{ event: "database_verify_key", detail: "fake-1: shop/db@production (opens it)", actor: "dashboard" }]);
    expect(auditText()).not.toContain(KEY);
  });

  it("answers that a key does not open it as an answer, not as an error", async () => {
    fake.state.acceptedKey = OTHER_KEY;
    const r = await verifyKey(ctx(), { ref: db, identity: KEY });
    expect(r).toEqual({ ok: true, value: { ok: false, reason: "wrong_key" } });
    expect(audits[0]).toMatchObject({ event: "database_verify_key", detail: "fake-1: shop/db@production (wrong_key)" });
    expect(auditText()).not.toContain(KEY);
  });

  it("refuses a malformed key and a credential that may only read", async () => {
    expect(await verifyKey(ctx(), { ref: db, identity: "age1public" })).toMatchObject({ ok: false, error: { code: "invalid", message: KEY_PROBLEM } });
    expect(await verifyKey(ctx({ scope: "read" }), { ref: db, identity: KEY })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(fake.writes).toEqual([]);
  });
});

describe("cloneDatabase", () => {
  const clone = { ref: db, from: at("replica"), confirm: "shop/db@production" };

  it("replaces the data with a copy, with the target's reference typed out, and audits both", async () => {
    const r = await cloneDatabase(ctx(), clone);
    expect(r).toMatchObject({ ok: true, value: { id: "run-1" } });
    expect(JSON.parse(fake.writes[0].body)).toEqual({ from: at("replica"), confirm: "shop/db@production" });
    expect(audits).toEqual([{ event: "database_clone", detail: "fake-1: shop/db@production from shop/replica@production (run run-1)", actor: "dashboard" }]);
  });

  it("needs the config scope: it overwrites data", async () => {
    for (const scope of ["read", "deploy"] as const) {
      expect(await cloneDatabase(ctx({ scope }), clone)).toMatchObject({ ok: false, error: { code: "forbidden", message: `this credential has the ${scope} scope; this needs the config scope` } });
    }
    expect(fake.writes).toEqual([]);
  });

  it("refuses a wrong confirmation, a copy over itself and a missing source, before asking the agent", async () => {
    expect(await cloneDatabase(ctx(), { ...clone, confirm: "shop/db" })).toMatchObject({ ok: false, error: { issues: [{ path: "confirm" }] } });
    expect(await cloneDatabase(ctx(), { ...clone, from: db })).toMatchObject({ ok: false, error: { issues: [{ path: "from" }] } });
    expect(await cloneDatabase(ctx(), { ...clone, from: { project: "", service: "", env: "" } })).toMatchObject({ ok: false, error: { issues: [{ path: "from" }] } });
    expect(fake.writes).toEqual([]);
    expect(audits[0].event).toBe("database_clone_failed");
  });

  it("copies a backup only with a key that is a key, and never logs it", async () => {
    const missing = await cloneDatabase(ctx(), { ...clone, backup: "shop/replica-1.dump.age" });
    expect(missing).toMatchObject({ ok: false, error: { code: "invalid", message: KEY_PROBLEM } });
    const ok = await cloneDatabase(ctx(), { ...clone, backup: "shop/replica-1.dump.age", identity: KEY });
    expect(ok.ok).toBe(true);
    expect(JSON.parse(fake.writes[0].body)).toMatchObject({ backup: "shop/replica-1.dump.age", identity: KEY });
    expect(auditText()).not.toContain(KEY);
  });

  it("brings the agent's refusal back: another engine", async () => {
    expect(await cloneDatabase(ctx(), { ...clone, from: at("legacy") })).toMatchObject({ ok: false, error: { code: "conflict" } });
  });
});

describe("rotatePassword", () => {
  const target = "shop/db@production";

  it("changes the password and lists the services that have to be redeployed", async () => {
    const r = await rotatePassword(ctx(), { ref: db, confirm: target });
    expect(r).toMatchObject({ ok: true, value: { stale: expect.arrayContaining([{ project: "shop", service: "web", env: "production" }]) } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ event: "database_rotate_password", detail: expect.stringMatching(/^fake-1: shop\/db@production \(\d+ services? to redeploy\)$/) });
  });

  it("needs the config scope", async () => {
    expect(await rotatePassword(ctx({ scope: "deploy" }), { ref: db, confirm: target })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(fake.writes).toEqual([]);
  });

  it("refuses a confirmation that is not the reference, before asking the agent", async () => {
    expect(await rotatePassword(ctx(), { ref: db, confirm: "db" })).toMatchObject({ ok: false, error: { code: "invalid", issues: [{ path: "confirm" }] } });
    expect(fake.writes).toEqual([]);
    expect(audits[0].event).toBe("database_rotate_password_failed");
  });

  it("brings the agent's refusal back: a database that is not managed has no password to rotate", async () => {
    expect(await rotatePassword(ctx(), { ref: at("external"), confirm: "shop/external@production" })).toMatchObject({ ok: false, error: { code: "conflict" } });
  });
});

describe("exploreRows", () => {
  it("reads a page signed, hides the secrets, and audits the table and the filter's column but never its value", async () => {
    const r = await exploreRows(ctx({ scope: "deploy" }), { ref: db, request: { table: "customers", filter: { column: "email", op: "contains", value: "client12@" } } });
    expect(r.ok && r.value.rows.map((row) => row[1].value)).toEqual(["client12@example.fr"]);
    expect(r.ok && r.value.rows[0][4]).toEqual({ hidden: true });
    expect(fake.requests.at(-1)).toMatchObject({ method: "POST", path: "/v2/services/shop%2Fdb%40production/explore/rows" });
    expect(audits.at(-1)).toMatchObject({ event: "database_read" });
    expect(auditText()).toContain("customers where email contains");
    expect(auditText()).not.toContain("client12@");
  });

  it("needs the deploy scope: a read token never reads data", async () => {
    expect(await exploreRows(ctx({ scope: "read" }), { ref: db, request: { table: "customers" } })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(fake.requests).toEqual([]);
  });

  it("answers an unknown table as the agent does", async () => {
    expect(await exploreRows(ctx(), { ref: db, request: { table: "nope" } })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("updateDatabaseServer", () => {
  it("asks for the update of the server of that engine, with the config scope", async () => {
    const c = ctx();
    expect(await updateDatabaseServer(c, "mysql")).toMatchObject({ ok: true, value: { container: "keelson-mysql", update: { phase: "downloading" } } });
    expect(await updateDatabaseServer(c, "postgres")).toMatchObject({ ok: true, value: { container: "keelson-postgres", update: { phase: "downloading" } } });
    expect(audits.map((a) => a.event)).toEqual(["mysql_update", "postgres_update"]);
    expect(await updateDatabaseServer(ctx({ scope: "deploy" }), "mysql")).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(fake.writes).toHaveLength(2);
  });
});

describe("upgradePostgres", () => {
  it("asks for an upgrade or for its trial alone, and audits which", async () => {
    const c = ctx();
    expect(await upgradePostgres(c, { version: 18, tryOnly: true })).toMatchObject({ ok: true, value: { upgrade: { to: 18, try_only: true } } });
    expect(await upgradePostgres(c, { version: 18, tryOnly: false })).toMatchObject({ ok: true, value: { upgrade: { to: 18 } } });
    expect(audits.map((a) => a.event)).toEqual(["postgres_upgrade_trial", "postgres_upgrade"]);
  });

  it("needs the config scope: every managed database of the server is in it", async () => {
    expect(await upgradePostgres(ctx({ scope: "deploy" }), { version: 18, tryOnly: false })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(fake.writes).toEqual([]);
  });
});
