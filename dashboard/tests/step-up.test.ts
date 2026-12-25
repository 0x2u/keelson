import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as policy from "@/lib/step-up-core";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-step-up-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
process.env.KEELSON_STEP_UP = "on"; // the default is off: these tests are about what happens when it is on

let sessionId = "";
vi.mock("@/lib/session", async () => {
  const { liveSession } = await import("@/lib/auth/store");
  return {
    currentSession: async () => (sessionId ? liveSession(sessionId) : null),
    clientInfo: async () => ({ ip: "198.51.100.9" }),
    requireSession: async () => (await import("./fake-account")).account(),
    currentAccount: async () => (sessionId && liveSession(sessionId) ? (await import("./fake-account")).account() : null),
  };
});

const { db } = await import("@/lib/db");
const store = await import("@/lib/auth/store");
const { stepUpError, unlock } = await import("@/lib/step-up");
const { totpCode } = await import("@/lib/auth/totp");

const PASSWORD = "operator-password-1";
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
};
const sensitive = policy.secrets();

beforeEach(() => {
  for (const table of ["sessions", "audit_log", "login_failures", "recovery_codes"]) db().exec(`DELETE FROM ${table}`);
  db().exec("DELETE FROM account_factors");
  sessionId = store.createSessionRecord({ account: "owner", ip: "198.51.100.9", userAgent: "test", method: "password" }).id;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function enrolTotp(): string {
  const secret = store.beginTotpSetup("owner");
  expect(store.confirmTotp("owner", totpCode(secret))).not.toBeNull();
  return secret;
}

describe("the policy: what needs the session to be unlocked", () => {
  const edit = (...path: (string | number)[]) => ({ op: "set", path });

  it("lets day-to-day edits through: timings, counts, retention and which events alert", () => {
    for (const key of ["schedule", "timezone", "keep", "keep_days", "timeout", "alert_after", "paused", "events", "thresholds", "cooldown"]) {
      expect(policy.configEdit([edit("services", "nightly", key)]), key).toEqual({ required: false });
    }
    expect(policy.configEdit([edit("services", "nightly", "schedule"), edit("services", "nightly", "timeout")])).toEqual({ required: false });
  });

  it("asks for what makes the server run something else or reach somewhere else", () => {
    for (const path of [
      ["services", "web", "image"],
      ["services", "web", "command"],
      ["services", "web", "volumes", 0],
      ["services", "web", "routes", 0, "hosts"],
      ["services", "web", "uses", 0, "connection"],
      ["services", "web", "source", "repo"],
      ["notify"],
    ]) {
      expect(policy.configEdit([edit(...path)]).required, path.join(".")).toBe(true);
    }
  });

  it("asks as soon as one operation of several is sensitive, and for no operation at all", () => {
    expect(policy.configEdit([edit("services", "web", "timeout"), edit("services", "web", "image")]).required).toBe(true);
    expect(policy.configEdit([]).required).toBe(true);
    expect(policy.configEdit([{ op: "remove", path: [] }]).required).toBe(true);
  });

  it("asks for a project created, a service or a project removed, and a project renamed, whatever it holds", () => {
    expect(policy.projectCreation("shop", true).required).toBe(true);
    expect(policy.serviceRemoval("shop", "web").required).toBe(true);
    expect(policy.projectFileRemoval("shop").required).toBe(true);
    const verdict = policy.projectRename("shop", "store");
    expect(verdict.required).toBe(true);
    expect(verdict.required && verdict.reason).toContain("shop");
  });

  it("asks for a record at Cloudflare unless it is new and for a host name the server declares", () => {
    expect(policy.dnsRecord("a.example.com", { declared: true, replacing: false })).toEqual({ required: false });
    expect(policy.dnsRecord("a.example.com", { declared: true, replacing: true }).required).toBe(true);
    expect(policy.dnsRecord("a.example.com", { declared: false, replacing: false }).required).toBe(true);
  });

  it("always asks for the raw editor, a restored version, secrets, connections and servers", () => {
    expect(policy.rawDocument("editor").required).toBe(true);
    expect(policy.rawDocument("restore").required).toBe(true);
    expect(policy.secrets().required).toBe(true);
    expect(policy.connectionChange("telegram", "ops", "write")).toMatchObject({ required: true, reason: expect.stringContaining("telegram/ops") });
    expect(policy.connectionChange("telegram", "ops", "delete").required).toBe(true);
    for (const what of ["add", "update", "delete", "install", "uninstall"] as const) expect(policy.servers(what).required).toBe(true);
  });
});

describe("asking the session to be unlocked", () => {
  it("asks nothing, whatever the change, unless step-up is turned on: it is off by default", async () => {
    const refusal = await stepUpError(policy.secrets(), "x");
    expect(refusal).toMatch(/Unlock changes first/); // on in this file
    for (const off of [undefined, "", "off", "false", "0", "no"]) {
      if (off === undefined) delete process.env.KEELSON_STEP_UP;
      else process.env.KEELSON_STEP_UP = off;
      expect(await stepUpError(policy.secrets(), "x")).toBeNull();
    }
    process.env.KEELSON_STEP_UP = "on";
    expect(await stepUpError(policy.secrets(), "x")).toMatch(/Unlock changes first/);
  });

  it("lets a change that needs nothing through without looking at the session", async () => {
    sessionId = "";
    expect(await stepUpError({ required: false }, "x")).toBeNull();
  });

  it("refuses a sensitive change to a session that has not unlocked, says why, and audits the demand", async () => {
    const message = await stepUpError(sensitive, "stored secrets");
    expect(message).toContain("Secrets are what a service runs with.");
    expect(message).toContain("Unlock changes");
    expect(store.recentAudit(5).map((e) => [e.event, e.detail])).toEqual([["step_up_required", "stored secrets"]]);
  });

  it("lets it through for ten minutes after the password and the code, and not a moment later", async () => {
    const secret = enrolTotp();
    expect(await unlock(form({ password: PASSWORD, code: totpCode(secret, Date.now() + 30_000) }))).toMatchObject({ until: expect.any(Number) });
    expect(await stepUpError(sensitive, "x")).toBeNull();
    const session = store.liveSession(sessionId)!;
    expect(session.elevatedUntil! - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(session.elevatedUntil! - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    db().prepare("UPDATE sessions SET elevated_until = ? WHERE id = ?").run(Date.now() - 1, sessionId);
    expect(await stepUpError(sensitive, "x")).toContain("Unlock changes");
  });
});

describe("unlocking", () => {
  it("needs the password: a wrong one unlocks nothing, is counted and audited", async () => {
    expect(await unlock(form({ password: "wrong" }))).toEqual({ error: "Wrong password." });
    expect(store.liveSession(sessionId)!.elevatedUntil).toBeNull();
    expect(store.recentAudit(5).map((e) => e.event)).toEqual(["security_confirm_failed"]);
    for (let i = 0; i < 4; i++) await unlock(form({ password: "wrong" }));
    expect(await unlock(form({ password: PASSWORD }))).toEqual({ error: "Too many failed attempts. Try again in a few minutes." });
  });

  it("with an authenticator enrolled, needs a code as well: a missing or wrong one unlocks nothing", async () => {
    const secret = enrolTotp();
    expect(await unlock(form({ password: PASSWORD }))).toEqual({ error: "That code is not valid." });
    expect(await unlock(form({ password: PASSWORD, code: "000000" }))).toEqual({ error: "That code is not valid." });
    expect(store.liveSession(sessionId)!.elevatedUntil).toBeNull();
    expect(store.recentAudit(5).map((e) => e.event)).toContain("step_up_failed");
    const ok = await unlock(form({ password: PASSWORD, code: totpCode(secret, Date.now() + 30_000) }));
    expect(ok.until).toBeGreaterThan(Date.now());
    expect(store.recentAudit(3).map((e) => e.event)).toContain("step_up_granted");
  });

  it("accepts a recovery code once", async () => {
    enrolTotp();
    const [code] = store.regenerateRecoveryCodes("owner");
    expect((await unlock(form({ password: PASSWORD, code }))).until).toBeGreaterThan(Date.now());
    db().prepare("UPDATE sessions SET elevated_until = NULL WHERE id = ?").run(sessionId);
    expect(await unlock(form({ password: PASSWORD, code }))).toEqual({ error: "That code is not valid." });
  });

  it("without an authenticator the password is enough, and a session that has ended unlocks nothing", async () => {
    expect((await unlock(form({ password: PASSWORD }))).until).toBeGreaterThan(Date.now());
    sessionId = "";
    expect(await unlock(form({ password: PASSWORD }))).toEqual({ error: "Your session has ended. Sign in again." });
  });

  it("is per session: unlocking one leaves another locked", async () => {
    await unlock(form({ password: PASSWORD }));
    const other = store.createSessionRecord({ account: "owner", ip: "203.0.113.7", userAgent: "other", method: "password" });
    expect(store.liveSession(other.id)!.elevatedUntil).toBeNull();
  });
});

describe("adding a way to sign in", () => {
  it("is refused to a session that has not unlocked, and an authenticator that is enabled cannot be restarted", async () => {
    const { startTotpSetupAction } = await import("@/app/auth-actions");
    const refused = await startTotpSetupAction();
    expect("error" in refused && refused.error).toContain("adds a way to sign in");
    expect(store.pendingTotpSecret("owner")).toBeNull();

    const secret = enrolTotp();
    await unlock(form({ password: PASSWORD, code: totpCode(secret, Date.now() + 30_000) }));
    const again = await startTotpSetupAction();
    expect("error" in again && again.error).toContain("already enabled");
    expect(store.totpEnabled("owner")).toBe(true); // the secret that protects the sign-in is untouched
  });
});
