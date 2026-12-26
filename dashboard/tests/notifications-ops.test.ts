import { Agent } from "undici";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Op } from "@/contract/types";
import { AgentClient } from "@/lib/agent";
import type { OpAuditEntry, OpScope, OpsContext } from "@/lib/ops/context";
import { setChannels, setLinks, setThresholds, testNotifications } from "@/lib/ops/notifications";
import { CONNECTION_TYPES } from "./connection-types";
import { FakeAgent } from "./fake-agent";

const pool = new Agent();
let fake: FakeAgent;
let audits: OpAuditEntry[];

const SERVER = "name: fake-1\nnotifications:\n  channels:\n    - telegram/ops\n  thresholds:\n    disk_percent: 90\n";
const PROJECT = "project: shop\nnotifications:\n  channels: [webhook/pager]\n  events: [job.failed]\n";

beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(async () => {
  await pool.close();
  await fake.close();
});
beforeEach(() => {
  fake.state.configs.server = { content: SERVER, version: 1 };
  fake.state.configs.projects.shop = { content: PROJECT, version: 1 };
  fake.state.capabilities.connection_types = CONNECTION_TYPES;
  fake.state.capabilities.events = ["deployment.failed", "service.down", "job.failed"];
  fake.state.notificationTest = [];
  fake.requests.length = 0;
});

function ctx(scope: OpScope = "config"): OpsContext {
  audits = [];
  return { agent: new AgentClient(fake.connection(), pool, "dashboard"), server: { id: "s1", name: "fake-1" }, actor: "dashboard", scope, audit: (e) => audits.push(e) };
}

const hashOf = async (scope: "server" | "shop"): Promise<string> => {
  const agent = new AgentClient(fake.connection(), pool, "dashboard");
  return (scope === "server" ? await agent.get("GET /v2/server/config", { fresh: true }) : await agent.get("GET /v2/projects/{project}/config", { params: { project: scope }, fresh: true })).hash;
};

/** The edits of the last write to the file, and the hash it named. */
function lastWrite(): { path: string; ops: Op[]; base_hash: string } {
  const w = fake.writes.at(-1);
  if (!w) throw new Error("nothing was written");
  const body = JSON.parse(w.body) as { ops: Op[]; base_hash: string };
  return { path: w.path, ...body };
}

describe("setChannels on the server", () => {
  it("patches server.yaml with the edit that sets the list, naming the hash it was read on", async () => {
    const baseHash = await hashOf("server");
    const r = await setChannels(ctx(), { scope: "server", channels: ["telegram/ops", "webhook/pager"], baseHash });
    expect(r).toMatchObject({ ok: true, value: { unchanged: false } });
    expect(lastWrite()).toEqual({ path: "/v2/server/config", base_hash: baseHash, ops: [{ op: "set", path: ["notifications", "channels"], value: ["telegram/ops", "webhook/pager"] }] });
    expect(audits).toEqual([{ event: "notifications_channels", detail: "fake-1: server channels (telegram/ops, webhook/pager)", actor: "dashboard" }]);
  });

  it("deletes the key when no channel is left", async () => {
    await setChannels(ctx(), { scope: "server", channels: [], baseHash: await hashOf("server") });
    expect(lastWrite().ops).toEqual([{ op: "delete", path: ["notifications", "channels"] }]);
    expect(audits[0].detail).toContain("(none)");
  });

  it("writes nothing when the file already says it", async () => {
    const r = await setChannels(ctx(), { scope: "server", channels: ["telegram/ops", "telegram/ops"], baseHash: await hashOf("server") });
    expect(r).toMatchObject({ ok: true, value: { unchanged: true } });
    expect(fake.writes).toHaveLength(0);
    expect(audits[0]).toMatchObject({ event: "notifications_channels" });
    expect(audits[0].detail).toContain("(unchanged)");
  });

  it("refuses a file that changed since it was read, with the hash it has now", async () => {
    const r = await setChannels(ctx(), { scope: "server", channels: [], baseHash: "stale" });
    expect(r).toMatchObject({ ok: false, error: { code: "changed", hash: await hashOf("server") } });
    expect(fake.writes).toHaveLength(0);
    expect(audits[0].event).toBe("notifications_channels_failed");
  });

  it("refuses what is not a channel, before writing", async () => {
    const baseHash = await hashOf("server");
    expect(await setChannels(ctx(), { scope: "server", channels: ["ops"], baseHash })).toMatchObject({ ok: false, error: { code: "invalid", issues: [{ path: "channels.0" }] } });
    // postgres-like: a type that exists and cannot receive events
    expect(await setChannels(ctx(), { scope: "server", channels: ["registry/hub"], baseHash })).toMatchObject({ ok: false, error: { code: "invalid", issues: [{ path: "channels.0", message: expect.stringContaining("registry") }] } });
    expect(await setChannels(ctx(), { scope: "server", channels: ["nosuch/x"], baseHash })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(fake.writes).toHaveLength(0);
  });

  it("refuses a section it cannot read rather than guessing", async () => {
    fake.state.configs.server = { content: "notifications:\n  channels: []\n  thresholds: 85\n", version: 1 };
    expect(await setChannels(ctx(), { scope: "server", channels: ["telegram/ops"], baseHash: await hashOf("server") })).toMatchObject({ ok: false, error: { code: "invalid", message: expect.stringContaining("Edit the file") } });
    expect(fake.writes).toHaveLength(0);
  });

  it("needs the config scope", async () => {
    expect(await setChannels(ctx("deploy"), { scope: "server", channels: [], baseHash: "x" })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });

  it("refuses a bad target before reading anything", async () => {
    const c = ctx();
    expect(await setChannels(c, { scope: "project", channels: [], baseHash: "x" })).toMatchObject({ ok: false, error: { issues: [{ path: "project" }] } });
    expect(await setChannels(c, { scope: "project", project: "Not A Name", channels: [], baseHash: "x" })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await setChannels(c, { scope: "server", project: "shop", channels: [], baseHash: "x" })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await setChannels(c, { scope: "server", channels: [], baseHash: "" })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(fake.requests.filter((r) => r.method === "GET" && r.path.includes("config"))).toHaveLength(0);
  });
});

describe("setChannels on a project", () => {
  it("patches the project's file through the configuration operation", async () => {
    const baseHash = await hashOf("shop");
    const r = await setChannels(ctx(), { scope: "project", project: "shop", channels: ["telegram/ops"], events: ["deployment.failed"], baseHash });
    expect(r.ok).toBe(true);
    expect(lastWrite()).toEqual({
      path: "/v2/projects/shop/config",
      base_hash: baseHash,
      ops: [
        { op: "set", path: ["notifications", "channels"], value: ["telegram/ops"] },
        { op: "set", path: ["notifications", "events"], value: ["deployment.failed"] },
      ],
    });
    expect(audits.map((a) => a.event)).toEqual(["config_patch", "notifications_channels"]);
    expect(audits[1].detail).toBe("fake-1: project shop channels (telegram/ops)");
  });

  it("removes the whole override when channels and events are cleared", async () => {
    await setChannels(ctx(), { scope: "project", project: "shop", channels: [], events: null, baseHash: await hashOf("shop") });
    expect(lastWrite().ops).toEqual([{ op: "delete", path: ["notifications"] }]);
  });

  it("answers an unknown project as the agent does", async () => {
    expect(await setChannels(ctx(), { scope: "project", project: "nope", channels: [], baseHash: "x" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("setLinks", () => {
  it("writes where the dashboard is, once, and takes it away again", async () => {
    const url = "https://keelson.example.com";
    expect(await setLinks(ctx(), { url, baseHash: await hashOf("server") })).toMatchObject({ ok: true });
    expect(lastWrite().ops).toEqual([{ op: "set", path: ["notifications", "dashboard_url"], value: url }]);
    expect(audits).toEqual([{ event: "notifications_links", detail: `fake-1: server alert links (${url})`, actor: "dashboard" }]);

    fake.state.configs.server = { content: `${SERVER}  dashboard_url: ${url}\n`, version: 2 };
    expect(await setLinks(ctx(), { url, baseHash: await hashOf("server") })).toMatchObject({ ok: true, value: { unchanged: true } });
    await setLinks(ctx(), { url: null, baseHash: await hashOf("server") });
    expect(lastWrite().ops).toEqual([{ op: "delete", path: ["notifications", "dashboard_url"] }]);
  });

  it("needs the scope that changes files", async () => {
    expect(await setLinks(ctx("deploy"), { url: null, baseHash: "x" })).toMatchObject({ ok: false });
    expect(fake.writes).toEqual([]);
  });
});

describe("setThresholds", () => {
  it("sets the thresholds and the cooldown that changed, deletes the ones put back to the default", async () => {
    const r = await setThresholds(ctx(), { diskPercent: null, memoryPercent: 80, cooldown: "10m", baseHash: await hashOf("server") });
    expect(r.ok).toBe(true);
    expect(lastWrite().ops).toEqual([
      { op: "delete", path: ["notifications", "thresholds", "disk_percent"] },
      { op: "set", path: ["notifications", "thresholds", "memory_percent"], value: 80 },
      { op: "set", path: ["notifications", "cooldown"], value: "10m" },
    ]);
    expect(audits[0].event).toBe("notifications_thresholds");
  });

  it("leaves out the events the agent does not know: it would refuse the file", async () => {
    await setThresholds(ctx(), { events: ["deployment.failed", "image.outdated"], baseHash: await hashOf("server") });
    expect(lastWrite().ops).toEqual([{ op: "set", path: ["notifications", "events"], value: ["deployment.failed"] }]);
    const none = await setThresholds(ctx(), { events: ["image.outdated"], baseHash: await hashOf("server") });
    expect(none).toMatchObject({ ok: false });
  });

  it("sets the events of the server, an empty list included", async () => {
    await setThresholds(ctx(), { events: [], baseHash: await hashOf("server") });
    expect(lastWrite().ops).toEqual([{ op: "set", path: ["notifications", "events"], value: [] }]);
  });

  it("writes nothing when nothing changes", async () => {
    expect(await setThresholds(ctx(), { diskPercent: 90, baseHash: await hashOf("server") })).toMatchObject({ ok: true, value: { unchanged: true } });
    expect(fake.writes).toHaveLength(0);
  });

  it("refuses values the agent would refuse", async () => {
    const baseHash = await hashOf("server");
    const c = ctx();
    expect(await setThresholds(c, { diskPercent: 0, baseHash })).toMatchObject({ ok: false, error: { issues: [{ path: "diskPercent" }] } });
    expect(await setThresholds(c, { memoryPercent: 101, baseHash })).toMatchObject({ ok: false, error: { issues: [{ path: "memoryPercent" }] } });
    expect(await setThresholds(c, { certWarnDays: 400, baseHash })).toMatchObject({ ok: false, error: { issues: [{ path: "certWarnDays" }] } });
    expect(await setThresholds(c, { diskPercent: 1.5, baseHash })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await setThresholds(c, { cooldown: "soon", baseHash })).toMatchObject({ ok: false, error: { issues: [{ path: "cooldown" }] } });
    expect(fake.writes).toHaveLength(0);
  });

  it("needs the config scope and a current file", async () => {
    expect(await setThresholds(ctx("deploy"), { diskPercent: 80, baseHash: "x" })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await setThresholds(ctx(), { diskPercent: 80, baseHash: "stale" })).toMatchObject({ ok: false, error: { code: "changed" } });
  });
});

describe("testNotifications", () => {
  it("answers the result of each channel and audits the count", async () => {
    fake.state.notificationTest = [
      { channel: "telegram/ops", ok: true },
      { channel: "webhook/pager", ok: false, reason: "timeout" },
    ];
    const r = await testNotifications(ctx("deploy"));
    expect(r).toMatchObject({ ok: true, value: { channels: [{ channel: "telegram/ops", ok: true }, { channel: "webhook/pager", ok: false, reason: "timeout" }] } });
    expect(fake.writes.at(-1)).toMatchObject({ method: "POST", path: "/v2/notifications/test" });
    expect(audits[0]).toEqual({ event: "notifications_test", detail: "fake-1: test message (1 of 2 delivered)", actor: "dashboard" });
  });

  it("needs the deploy scope", async () => {
    expect(await testNotifications(ctx("read"))).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(audits[0].event).toBe("notifications_test_failed");
  });
});
