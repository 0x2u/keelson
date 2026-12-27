import { createHash } from "node:crypto";
import { Agent } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AgentClient } from "@/lib/agent";
import { deleteProject, patchConfig, putConfig, restoreConfig, validateConfig } from "@/lib/ops/config";
import type { OpAuditEntry, OpScope, OpsContext } from "@/lib/ops/context";
import { deletePreview, putPreview } from "@/lib/ops/environments";
import { deleteSecrets, setSecrets } from "@/lib/ops/secrets";
import { act } from "@/lib/ops/services";
import { FakeAgent } from "./fake-agent";

const pool = new Agent();
let fake: FakeAgent;
let audits: OpAuditEntry[];

beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(async () => {
  await pool.close();
  await fake.close();
});
afterEach(() => {
  fake.requests.length = 0;
});

function ctx(scope: OpScope = "config"): OpsContext {
  audits = [];
  return { agent: new AgentClient(fake.connection(), pool, "dashboard"), server: { id: "s1", name: "fake-1" }, actor: "dashboard", scope, audit: (e) => audits.push(e) };
}

const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 32);
const web = { project: "shop", service: "web", env: "production" };

describe("service actions", () => {
  it("stops a service, signed, and audits it", async () => {
    const r = await act(ctx("deploy"), { ref: web, action: "stop" });
    expect(r).toMatchObject({ ok: true, value: { service: "web", state: "stopped" } });
    expect(JSON.parse(fake.writes[0].body)).toEqual({ action: "stop" });
    expect(audits[0]).toMatchObject({ event: "service_stop", detail: "fake-1: shop/web@production" });
  });
  it("refuses a read-only credential and an unknown action before asking the agent", async () => {
    expect(await act(ctx("read"), { ref: web, action: "stop" })).toMatchObject({ ok: false, error: { code: "forbidden", status: 403 } });
    expect(await act(ctx("deploy"), { ref: web, action: "reboot" as never })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(fake.writes).toHaveLength(0);
  });
});

describe("secrets", () => {
  it("sets a value and answers the services that need a redeploy, without a value in the audit line", async () => {
    const r = await setSecrets(ctx(), { scope: "project:shop", set: { DATABASE_URL: "postgres://hunter2" } });
    expect(r.ok).toBe(true);
    expect(JSON.stringify(audits)).not.toContain("hunter2");
    expect(audits[0].detail).toContain("DATABASE_URL");
  });
  it("refuses a bad scope, a bad name, an empty value and an empty request, before asking the agent", async () => {
    const c = ctx();
    expect(await setSecrets(c, { scope: "nowhere", set: { A: "1" } })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await setSecrets(c, { scope: "server", set: { "1A": "1" } })).toMatchObject({ ok: false, error: { issues: [{ path: "set.1A" }] } });
    expect(await setSecrets(c, { scope: "server", set: { A: "" } })).toMatchObject({ ok: false, error: { issues: [{ path: "set.A" }] } });
    expect(await setSecrets(c, { scope: "server" })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(fake.writes).toHaveLength(0);
  });
  it("needs the config scope", async () => {
    expect(await setSecrets(ctx("deploy"), { scope: "server", set: { A: "1" } })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });
  it("deletes the secrets of a scope", async () => {
    const r = await deleteSecrets(ctx(), { scope: "server" });
    expect(r.ok).toBe(true);
    expect(audits[0].event).toBe("secrets_delete");
  });
});

describe("previews", () => {
  const services = { web: { tag: "pr-7" } };
  it("refuses a name that is not a preview's, an empty service list and an ambiguous request", async () => {
    const c = ctx("deploy");
    for (const name of ["PR 7", "pr-0", "pr-07", "feature", "pr-1234567"]) {
      expect(await putPreview(c, { project: "shop", name, services })).toMatchObject({ ok: false, error: { issues: [{ path: "name" }] } });
      expect(await deletePreview(c, { project: "shop", name })).toMatchObject({ ok: false, error: { issues: [{ path: "name" }] } });
    }
    expect(await putPreview(c, { project: "shop", name: "pr-7", services: {} })).toMatchObject({ ok: false, error: { issues: [{ path: "services" }] } });
    expect(await putPreview(c, { project: "shop", name: "pr-7", services: { web: { tag: "a", sha: "abc1234" } } })).toMatchObject({ ok: false, error: { issues: [{ path: "services.web" }] } });
    expect(fake.writes).toHaveLength(0);
  });
  it("answers not_found for a project without a template", async () => {
    expect(await putPreview(ctx("deploy"), { project: "shop", name: "pr-7", services })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
  it("creates a preview from a template, then deletes it", async () => {
    const p = fake.state.projects[0];
    const before = [...p.environments];
    p.environments = [...before, { name: "previews", kind: "template", enabled: true, services: ["web"], hosts: [], state: "live" }];
    try {
      const made = await putPreview(ctx("deploy"), { project: "shop", name: "pr-7", template: "previews", services });
      expect(made).toMatchObject({ ok: true, value: { name: "pr-7", created: true } });
      expect(audits[0].event).toBe("preview_put");
      expect(await deletePreview(ctx("deploy"), { project: "shop", name: "pr-7" })).toEqual({ ok: true, value: null });
      expect(await deletePreview(ctx("deploy"), { project: "shop", name: "pr-7" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    } finally {
      p.environments = before;
    }
  });
});

describe("a project's file", () => {
  const current = () => fake.state.configs.projects.shop.content;

  it("validates without auditing, with the line of the problem", async () => {
    const r = await validateConfig(ctx("read"), { project: "shop", content: "INVALID\n" });
    expect(r).toMatchObject({ ok: true, value: { ok: false, issues: [{ line: 1 }] } });
    expect(audits).toEqual([]);
  });
  it("wants exactly one of a document and edits, and a real project name", async () => {
    expect(await validateConfig(ctx(), { project: "shop" })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await validateConfig(ctx(), { project: "../x", content: "a" })).toMatchObject({ ok: false, error: { issues: [{ path: "project" }] } });
  });
  it("saves a new version, and refuses a write made on an old hash with the current one", async () => {
    const base = current();
    const next = `${base}# edited\n`;
    const saved = await putConfig(ctx(), { project: "shop", content: next, baseHash: hash(base), comment: "why" });
    expect(saved).toMatchObject({ ok: true, value: { unchanged: false, version: 2 } });
    expect(audits[0]).toMatchObject({ event: "config_put", detail: "fake-1: shop (version 2)" });
    const stale = await putConfig(ctx(), { project: "shop", content: `${base}# other\n`, baseHash: hash(base) });
    expect(stale).toMatchObject({ ok: false, error: { code: "changed", hash: hash(next) } });
    expect(audits[0].event).toBe("config_put_failed");
  });
  it("refuses a document with errors unless forced, and an empty one before asking", async () => {
    const base = current();
    expect(await putConfig(ctx(), { project: "shop", content: `${base}INVALID\n`, baseHash: hash(base) })).toMatchObject({ ok: false, error: { code: "invalid", issues: [{ line: expect.any(Number) }] } });
    expect(await putConfig(ctx(), { project: "shop", content: "  \n", baseHash: hash(base) })).toMatchObject({ ok: false, error: { issues: [{ path: "content" }] } });
  });
  it("restores an older version as a new one", async () => {
    const before = current();
    const first = fake.configHistory.shop?.[0];
    if (!first) throw new Error("the previous test left a version");
    const r = await restoreConfig(ctx(), { project: "shop", version: first.id, baseHash: hash(before) });
    expect(r.ok).toBe(true);
    expect(await restoreConfig(ctx(), { project: "shop", version: 0, baseHash: hash(current()) })).toMatchObject({ ok: false, error: { issues: [{ path: "version" }] } });
  });
  it("needs the config scope to write", async () => {
    expect(await putConfig(ctx("deploy"), { project: "shop", content: "a", baseHash: "x" })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await patchConfig(ctx("deploy"), { project: "shop", ops: [], baseHash: "x" })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });
  it("deletes a project only with a said policy for its volumes", async () => {
    expect(await deleteProject(ctx(), { project: "shop", volumes: undefined as never })).toMatchObject({ ok: false, error: { issues: [{ path: "volumes" }] } });
    expect(fake.writes).toHaveLength(0);
  });
});
