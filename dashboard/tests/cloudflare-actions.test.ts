import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeCloudflare } from "./fake-cloudflare";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-cloudflare-actions-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;

let password: string | null = null;
vi.mock("@/lib/session", () => ({ requireSession: async () => {}, clientInfo: async () => ({ ip: "198.51.100.4" }) }));
vi.mock("@/lib/auth/confirm", () => ({ confirmPassword: async () => password }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { db } = await import("@/lib/db");
const actions = await import("@/app/cloudflare-actions");
const integrations = await import("@/lib/integrations");
const store = await import("@/lib/auth/store");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

let cf: FakeCloudflare;
beforeEach(() => {
  db().exec("DELETE FROM connections; DELETE FROM audit_log");
  password = null;
  cf = new FakeCloudflare();
  cf.addZone("example.com");
  vi.stubGlobal("fetch", cf.fetch);
});

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe("connecting Cloudflare", () => {
  it("verifies the token and its zones, stores it as cloudflare/default encrypted, and audits without it", async () => {
    expect(await actions.connectCloudflareAction({}, form({ token: cf.token }))).toEqual({ ok: true });
    expect(integrations.cloudflareToken()).toBe(cf.token);
    expect(integrations.cloudflareSummary()).toMatchObject({ ref: "cloudflare/default", tokenId: "tok-0001" });
    expect(JSON.stringify(db().prepare("SELECT * FROM connections").all())).not.toContain(cf.token);
    const audit = JSON.stringify(store.recentAudit(10));
    expect(audit).toContain("cloudflare_connected");
    expect(audit).not.toContain(cf.token);
  });

  it("needs the password again, and stores nothing without it", async () => {
    password = "Wrong password.";
    expect(await actions.connectCloudflareAction({}, form({ token: cf.token }))).toEqual({ error: "Wrong password." });
    expect(integrations.cloudflareToken()).toBeNull();
    expect(cf.calls).toEqual([]);
  });

  it("refuses an empty or malformed token, one Cloudflare does not accept, and one that sees no zone", async () => {
    expect((await actions.connectCloudflareAction({}, form({ token: "" }))).error).toMatch(/Paste/);
    expect((await actions.connectCloudflareAction({}, form({ token: "has space" }))).error).toMatch(/does not look like/);
    cf.status = "disabled";
    expect((await actions.connectCloudflareAction({}, form({ token: cf.token }))).error).toBeDefined();
    cf.status = "active";
    cf.zones = [];
    expect((await actions.connectCloudflareAction({}, form({ token: cf.token }))).error).toMatch(/sees no zone/);
    expect(integrations.cloudflareToken()).toBeNull();
  });

  it("replaces the token in place", async () => {
    await actions.connectCloudflareAction({}, form({ token: cf.token }));
    cf.token = "cf-second-token-0123456789abcdef";
    await actions.connectCloudflareAction({}, form({ token: cf.token }));
    expect(integrations.cloudflareToken()).toBe("cf-second-token-0123456789abcdef");
    expect(db().prepare("SELECT count(*) AS n FROM connections WHERE type = 'cloudflare'").get()).toEqual({ n: 1 });
  });
});

describe("disconnecting Cloudflare", () => {
  it("needs the password, deletes the token and audits it", async () => {
    await actions.connectCloudflareAction({}, form({ token: cf.token }));
    password = "Enter your current password to confirm.";
    expect((await actions.disconnectCloudflareAction({}, form({}))).error).toBeDefined();
    expect(integrations.cloudflareToken()).toBe(cf.token);
    password = null;
    expect(await actions.disconnectCloudflareAction({}, form({}))).toEqual({ ok: true });
    expect(integrations.cloudflareToken()).toBeNull();
    expect(store.recentAudit(10).map((e) => e.event)).toContain("cloudflare_disconnected");
  });
});
