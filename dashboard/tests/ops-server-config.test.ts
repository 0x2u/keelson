import { createHash } from "node:crypto";
import { Agent } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AgentClient } from "@/lib/agent";
import type { OpAuditEntry, OpScope, OpsContext } from "@/lib/ops/context";
import { adoptObserved } from "@/lib/ops/observed";
import { patchServerConfig, putServerConfig, restoreServerConfig, validateServerConfig } from "@/lib/ops/server-config";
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

/** The hash of a project's file, or of the server's when no project is named. */
async function currentHash(project?: string): Promise<string> {
  const agent = ctx().agent;
  return project ? (await agent.get("GET /v2/projects/{project}/config", { params: { project } })).hash : (await agent.get("GET /v2/server/config", {})).hash;
}

const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 32);

describe("the server's file", () => {
  it("checks a document without writing it or the audit log", async () => {
    const c = ctx("read");
    expect(await validateServerConfig(c, { content: "x: INVALID\n" })).toMatchObject({ ok: true, value: { ok: false, issues: [{ line: 1 }] } });
    expect(fake.writes.map((w) => w.method)).toEqual(["POST"]);
    expect(audits).toHaveLength(0);
  });
  it("wants a document or edits, not both", async () => {
    const c = ctx();
    expect(await validateServerConfig(c, {})).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await validateServerConfig(c, { content: "a: 1\n", ops: [{ op: "set", path: ["a"], value: 1 }] })).toMatchObject({ ok: false, error: { code: "invalid" } });
  });
  it("writes the whole file on the hash it was read on, and audits it", async () => {
    const before = await currentHash();
    const r = await putServerConfig(ctx(), { content: "name: renamed\n", baseHash: before, comment: "rename" });
    expect(r).toMatchObject({ ok: true, value: { unchanged: false, hash: hash("name: renamed\n") } });
    expect(audits[0]).toMatchObject({ event: "server_config_put", detail: expect.stringContaining("fake-1: server file (version") });
  });
  it("refuses a file changed under the writer with the hash it has now", async () => {
    const r = await putServerConfig(ctx(), { content: "name: other\n", baseHash: "0".repeat(32) });
    expect(r).toMatchObject({ ok: false, error: { code: "changed", hash: hash("name: renamed\n") } });
    expect(audits[0].event).toBe("server_config_put_failed");
  });
  it("refuses an empty file, a long comment and a credential without the config scope, before asking the agent", async () => {
    fake.requests.length = 0;
    expect(await putServerConfig(ctx(), { content: "  \n" })).toMatchObject({ ok: false, error: { issues: [{ path: "content" }] } });
    expect(await putServerConfig(ctx(), { content: "a: 1\n", comment: "x".repeat(501) })).toMatchObject({ ok: false, error: { issues: [{ path: "comment" }] } });
    expect(await putServerConfig(ctx("deploy"), { content: "a: 1\n" })).toMatchObject({ ok: false, error: { code: "forbidden", status: 403 } });
    expect(await patchServerConfig(ctx("deploy"), { ops: [{ op: "set", path: ["a"], value: 1 }], baseHash: "x" })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(fake.writes).toHaveLength(0);
  });
  it("edits by operations and refuses an empty list", async () => {
    const current = await currentHash();
    expect(await patchServerConfig(ctx(), { ops: [], baseHash: current })).toMatchObject({ ok: false, error: { issues: [{ path: "ops" }] } });
    const r = await patchServerConfig(ctx(), { ops: [{ op: "set", path: ["timezone"], value: "UTC" }], baseHash: current });
    expect(r.ok).toBe(true);
    expect(audits[0].event).toBe("server_config_patch");
  });
  it("puts an older version back as a new one", async () => {
    const versions = fake.configHistory.server ?? [];
    expect(versions.length).toBeGreaterThan(1);
    const current = await currentHash();
    const r = await restoreServerConfig(ctx(), { version: versions[0].id, baseHash: current });
    expect(r).toMatchObject({ ok: true, value: { content: versions[0].content } });
    expect(audits[0]).toMatchObject({ event: "server_config_restore", detail: expect.stringContaining(`server file version ${versions[0].id}`) });
    expect(await restoreServerConfig(ctx(), { version: 0, baseHash: current })).toMatchObject({ ok: false, error: { issues: [{ path: "version" }] } });
  });
});

describe("adopting an observed container", () => {
  const observed = (container: string, adoptable = true) => ({ container, image: "nginx:1", state: "running", status: "Up", created: "2026-11-01T00:00:00Z", ports: [], volumes: [], adoptable, ...(adoptable ? {} : { reason: "it mounts the Docker socket" }) });

  it("writes the service into the project's file on its hash, defaults the environment and audits it", async () => {
    fake.state.observed = [observed("legacy")];
    const base = await currentHash("shop");
    const r = await adoptObserved(ctx(), { container: "legacy", ref: { project: "shop", service: "legacy" }, baseHash: base });
    expect(r).toMatchObject({ ok: true, value: { project: "shop", service: "legacy", env: "production" } });
    expect(audits[0]).toMatchObject({ event: "observed_adopt", detail: "fake-1: legacy as shop/legacy (shop/legacy@production)" });
    expect(fake.state.observed).toHaveLength(0);
  });
  it("refuses a file changed since it was read, with its current hash", async () => {
    fake.state.observed = [observed("legacy")];
    const r = await adoptObserved(ctx(), { container: "legacy", ref: { project: "shop", service: "legacy" }, baseHash: "0".repeat(32) });
    expect(r).toMatchObject({ ok: false, error: { code: "changed", hash: expect.any(String) } });
  });
  it("refuses a container the agent cannot adopt and bad names before asking the agent", async () => {
    fake.state.observed = [observed("docker-ui", false)];
    expect(await adoptObserved(ctx(), { container: "docker-ui", ref: { project: "ui", service: "ui" } })).toMatchObject({ ok: false, error: { code: "conflict", message: "it mounts the Docker socket" } });
    fake.requests.length = 0;
    expect(await adoptObserved(ctx(), { container: "../x", ref: { project: "ui", service: "ui" } })).toMatchObject({ ok: false, error: { issues: [{ path: "container" }] } });
    expect(await adoptObserved(ctx(), { container: "legacy", ref: { project: "Shop", service: "ui" } })).toMatchObject({ ok: false, error: { issues: [{ path: "ref.project" }] } });
    expect(await adoptObserved(ctx("deploy"), { container: "legacy", ref: { project: "shop", service: "ui" } })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(fake.writes).toHaveLength(0);
  });
});
