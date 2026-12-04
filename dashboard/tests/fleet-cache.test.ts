import { Agent } from "undici";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentClient } from "@/lib/agent";
import { ServerFeed } from "@/lib/fleet-cache";
import type { FleetChange } from "@/lib/fleet-cache-core";
import { FakeAgent } from "./fake-agent";
import { meta } from "./fixtures";

const pool = new Agent();
let fake: FakeAgent;
let feed: ServerFeed | undefined;
let changes: FleetChange[];
let seen: number[];

beforeEach(async () => {
  fake = await FakeAgent.start();
  changes = [];
  seen = [];
});
afterEach(async () => {
  feed?.stop();
  feed = undefined;
  await fake.close();
});
afterAll(() => pool.close());

function startFeed(over: Partial<ConstructorParameters<typeof ServerFeed>[0]> = {}): ServerFeed {
  feed = new ServerFeed({
    meta: meta(),
    lastSeen: null,
    client: () => new AgentClient(fake.connection(), pool),
    onChange: (c) => changes.push(c),
    onSeen: (at) => seen.push(at),
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
    random: () => 0,
    refreshDelayMs: 5,
    systemEveryMs: 60_000,
    ...over,
  });
  feed.start();
  return feed;
}

async function until(what: string, ok: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("the first load", () => {
  it("reads the server in full: info, system, every project with its services, deployments, proxy, connections", async () => {
    const f = startFeed();
    await f.ready;
    const s = f.snapshot;
    expect(s.reach).toBe("up");
    expect(s.info?.name).toBe("fake-1");
    expect(s.system?.host.cpus).toBe(2);
    expect(s.projects.map((p) => [p.name, p.services.length])).toEqual([["shop", 4]]);
    expect(s.deployments.map((d) => d.id)).toEqual(["d-1", "d-2"]);
    expect(s.proxy?.type).toBe("caddy");
    expect(s.connections.map((c) => c.name)).toEqual(["ops"]);
    expect(seen).toHaveLength(1);
    expect(s.lastSeen).toBe(seen[0]);
  });

  it("reads a machine that only builds for its info and system, not for projects it cannot have", async () => {
    const f = startFeed({ meta: meta({ serves: false, transport: "relay" }) });
    await f.ready;
    expect(f.snapshot.reach).toBe("up");
    expect(f.snapshot.projects).toEqual([]);
    expect(fake.requests.map((r) => r.path)).not.toContain("/v2/projects");
  });

  it("is down with the reason when the agent does not answer, and loads once it does", async () => {
    fake.setDown(true);
    const f = startFeed();
    await f.ready;
    expect(f.snapshot).toMatchObject({ reach: "down", error: "the agent is not available" });
    fake.setDown(false);
    await until("the load after the stream connects", () => f.snapshot.reach === "up");
    expect(f.snapshot.projects).toHaveLength(1);
  });

  it("keeps what an optional part cannot give: a failing observed list does not make the server down", async () => {
    const f = startFeed({ client: () => new AgentClient({ ...fake.connection(), token: fake.token }, pool) });
    await f.ready;
    expect(f.snapshot.reach).toBe("up");
    expect(f.snapshot.observed).toEqual([]);
  });
});

describe("following the event stream", () => {
  it("patches the snapshot from a deployment's events, without reading the deployments again", async () => {
    const f = startFeed();
    await f.ready;
    await until("the stream", () => fake.streamCount === 1);
    const before = fake.requests.filter((r) => r.path === "/v2/deployments").length;
    const d = await client().send("POST /v2/services/{ref}/deployments", { params: { ref: "shop/worker@production" }, body: { tag: "v7" } });
    await until("the deployment in the snapshot", () => f.snapshot.deployments.some((x) => x.id === d.id && x.status === "succeeded"));
    expect(f.snapshot.projects[0].services.find((s) => s.service === "worker")).toMatchObject({ version: "v7", last_deployment: { id: d.id } });
    expect(fake.requests.filter((r) => r.path === "/v2/deployments" && r.method === "GET")).toHaveLength(before);
    expect(changes.some((c) => c.slices.includes("deployments"))).toBe(true);
  });

  it("finds at its regular pass what no event told (a service gone down), and tells pages nothing when nothing changed", async () => {
    const f = startFeed({ systemEveryMs: 40 });
    await f.ready;
    changes.length = 0;
    await until("a quiet pass", () => fake.requests.filter((r) => r.path === "/v2/deployments" && r.method === "GET").length >= 2);
    expect(changes.filter((c) => c.slices.includes("services"))).toEqual([]);

    fake.state.projects[0].services[0].state = "down";
    await until("the service down in the snapshot", () => f.snapshot.projects[0].services[0].state === "down");
    expect(changes.some((c) => c.slices.includes("services"))).toBe(true);
  });

  it("reads a project again when its configuration changed, once for a burst of events", async () => {
    const f = startFeed();
    await f.ready;
    await until("the stream", () => fake.streamCount === 1);
    fake.requests.length = 0;
    fake.state.projects[0] = { ...fake.state.projects[0], hash: "new-hash" };
    for (let i = 0; i < 4; i++) fake.emit("config.changed", { project: "shop" }, { project: "shop", hash: "new-hash", source: "api" });
    await until("the project read again", () => f.snapshot.projects[0].hash === "new-hash");
    expect(fake.requests.filter((r) => r.path === "/v2/projects/shop")).toHaveLength(1);
  });

  it("goes down when the stream drops, and after reconnecting loads again and resumes after what it saw", async () => {
    const f = startFeed();
    await f.ready;
    await until("the stream", () => fake.streamCount === 1);
    fake.setDown(true);
    fake.dropStreams();
    await until("down", () => f.snapshot.reach === "down");
    expect(changes.some((c) => c.slices.includes("status"))).toBe(true);
    fake.state.projects[0] = { ...fake.state.projects[0], enabled: false };
    fake.setDown(false);
    await until("up again with fresh data", () => f.snapshot.reach === "up" && !f.snapshot.projects[0].enabled);
    const reconnect = fake.requests.filter((r) => r.path === "/v2/events").at(-1);
    expect(reconnect?.headers["last-event-id"]).toBeDefined();
  });

  it("loads in full when the agent says it cannot resume the stream", async () => {
    const f = startFeed();
    await f.ready;
    await until("the stream", () => fake.streamCount === 1);
    fake.requests.length = 0;
    fake.state.projects[0] = { ...fake.state.projects[0], enabled: false };
    fake.resync();
    await until("the full load", () => !f.snapshot.projects[0].enabled);
    expect(fake.requests.some((r) => r.path === "/v2/info")).toBe(true);
  });

  it("ends with what the agent says when an event arrives during a load: neither is lost", async () => {
    const f = startFeed();
    await f.ready;
    await until("the stream", () => fake.streamCount === 1);
    const load = f.load();
    fake.find("shop", "web").state = "down";
    const e = fake.emit("service.state", { project: "shop", service: "web", env: "production" }, { state: "down", previous: "live", version: "v2" });
    await load;
    await until("the event applied", () => f.snapshot.lastEventSeq >= e.seq);
    expect(f.snapshot.projects[0].services.find((s) => s.service === "web" && s.env === "production")?.state).toBe("down");
  });

  it("ignores a frame that is not an event (the agent's own error frame) instead of corrupting the sequence", async () => {
    const f = startFeed();
    await f.ready;
    await until("the stream", () => fake.streamCount === 1);
    const seq = f.snapshot.lastEventSeq;
    fake.sendStreamError();
    fake.emit("proxy.drift", {}, { in_sync: true });
    await until("the event", () => f.snapshot.lastEventSeq > seq);
    expect(Number.isFinite(f.snapshot.lastEventSeq)).toBe(true);
  });
});

function client(): AgentClient {
  return new AgentClient(fake.connection(), pool);
}
