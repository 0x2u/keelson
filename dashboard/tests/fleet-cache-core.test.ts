import { describe, expect, it } from "vitest";
import type { ServerEvent } from "@/contract/types";
import { DEPLOYMENTS_KEPT, applyEvent, down, emptySnapshot, loaded, mapLimit, mergeRefresh, sseFrame, upsertDeployment, withProject, withoutProject, type Loaded } from "@/lib/fleet-cache-core";
import { ago, deployment, environment, info, meta, project, service, snapshot, system } from "./fixtures";

let seq = 0;
const event = <T extends ServerEvent["type"]>(type: T, over: Partial<ServerEvent> = {}, data?: unknown): ServerEvent => ({ seq: ++seq, time: ago(0), type, project: "shop", service: "web", env: "production", ...(data === undefined ? {} : { data }), ...over });

describe("deployments in a snapshot", () => {
  it("keeps the newest first, replaces one that is already there and bounds the list", () => {
    const a = deployment({ id: "a", created_at: ago(3000) });
    const b = deployment({ id: "b", created_at: ago(2000) });
    expect(upsertDeployment([a], b).map((d) => d.id)).toEqual(["b", "a"]);
    expect(upsertDeployment([b, a], { ...a, status: "failed" }).map((d) => [d.id, d.status])).toEqual([["b", "succeeded"], ["a", "failed"]]);
    const many = Array.from({ length: DEPLOYMENTS_KEPT + 5 }, (_, i) => deployment({ id: `d${String(i).padStart(3, "0")}`, created_at: ago(i * 1000) }));
    expect(upsertDeployment(many, deployment({ id: "new", created_at: ago(-1000) }))).toHaveLength(DEPLOYMENTS_KEPT);
  });
});

describe("applying an event", () => {
  it("records the sequence number, and a resync asks for everything", () => {
    const r = applyEvent(snapshot(), event("resync", { seq: 40 }));
    expect(r.snapshot.lastEventSeq).toBe(40);
    expect(r.refresh).toEqual([{ kind: "all" }]);
  });

  it("never moves the sequence number back", () => {
    expect(applyEvent(snapshot({ lastEventSeq: 50 }), event("job.run", { seq: 3 }, undefined)).snapshot.lastEventSeq).toBe(50);
  });

  it("puts a deployment in the list and on its service, and asks for the system (the build queue moved)", () => {
    const d = deployment({ id: "d2", status: "running", created_at: ago(0) });
    const r = applyEvent(snapshot(), event("deployment.created", {}, d));
    expect(r.snapshot.deployments.map((x) => x.id)).toEqual(["d2"]);
    expect(r.snapshot.projects[0].services[0].last_deployment?.id).toBe("d2");
    expect(r.changed).toEqual(["deployments", "services"]);
    expect(r.refresh).toEqual([{ kind: "system" }]);
  });

  it("reads the project again when a deployment finishes: what serves may have changed", () => {
    const r = applyEvent(snapshot(), event("deployment.finished", {}, deployment({ status: "succeeded" })));
    expect(r.refresh).toEqual([{ kind: "system" }, { kind: "project", project: "shop" }]);
  });

  it("does not let an older deployment that finishes late replace the service's newest one", () => {
    const newest = deployment({ id: "new", created_at: ago(1000) });
    const snap = snapshot({ projects: [project({ services: [service({ last_deployment: newest })] })] });
    const r = applyEvent(snap, event("deployment.finished", {}, deployment({ id: "old", status: "failed", created_at: ago(60_000) })));
    expect(r.snapshot.projects[0].services[0].last_deployment?.id).toBe("new");
    expect(r.snapshot.deployments.map((d) => d.id)).toEqual(["old"]);
  });

  it("sets the state and version of the service a state event names, and remembers the version it left", () => {
    const r = applyEvent(snapshot(), event("service.state", {}, { state: "down", previous: "live", version: "v3" }));
    expect(r.snapshot.projects[0].services[0]).toMatchObject({ state: "down", version: "v3", previous_version: "v2" });
    expect(r.changed).toEqual(["services"]);
  });

  it("reads the project when the state event names a service the snapshot does not know", () => {
    const r = applyEvent(snapshot(), event("service.state", { service: "worker" }, { state: "live", previous: "unknown" }));
    expect(r.refresh).toEqual([{ kind: "project", project: "shop" }]);
    expect(r.changed).toEqual([]);
  });

  it("replaces or adds an environment, and reads the project for its new services", () => {
    const staging = environment({ name: "staging" });
    const r = applyEvent(snapshot(), event("environment.updated", { env: "staging" }, staging));
    expect(r.snapshot.projects[0].environments.map((e) => e.name)).toEqual(["production", "staging"]);
    expect(r.refresh).toEqual([{ kind: "project", project: "shop" }]);
    expect(applyEvent(snapshot({ projects: [] }), event("environment.updated", {}, staging)).refresh).toEqual([{ kind: "projects" }]);
  });

  it("removes an environment with its services", () => {
    const snap = snapshot({ projects: [project({ environments: [environment(), environment({ name: "pr-1" })], services: [service(), service({ env: "pr-1" })] })] });
    const r = applyEvent(snap, event("environment.removed", { env: "pr-1" }, { project: "shop", name: "pr-1" }));
    expect(r.snapshot.projects[0].environments.map((e) => e.name)).toEqual(["production"]);
    expect(r.snapshot.projects[0].services.map((s) => s.env)).toEqual(["production"]);
  });

  it("only announces what it cannot patch: configuration, secrets and connections", () => {
    expect(applyEvent(snapshot(), event("config.changed", {}, { project: "shop", hash: "h", source: "api" })).refresh).toEqual([{ kind: "project", project: "shop" }, { kind: "observed" }]);
    expect(applyEvent(snapshot(), event("config.changed", {}, { hash: "h", source: "file" })).refresh.map((r) => r.kind)).toEqual(["info", "projects", "proxy", "connections"]);
    expect(applyEvent(snapshot(), event("secrets.changed", {}, { scope: "shop", changed: ["K"], removed: [] })).refresh).toEqual([{ kind: "project", project: "shop" }]);
    expect(applyEvent(snapshot(), event("secrets.changed", { project: "" }, { scope: "", changed: ["K"], removed: [] })).refresh).toEqual([{ kind: "projects" }]);
    expect(applyEvent(snapshot(), event("connection.changed", {}, { name: "ops", deleted: false })).refresh).toEqual([{ kind: "connections" }, { kind: "projects" }]);
  });

  it("puts a job run on its job", () => {
    const snap = snapshot({ projects: [project({ services: [service({ kind: "job", job: { action: "run", paused: false } })] })] });
    const run = { project: "shop", service: "web", env: "production", id: "r1", trigger: "schedule", status: "failed", started_at: ago(0) };
    const r = applyEvent(snap, event("job.run", {}, run));
    expect(r.snapshot.projects[0].services[0].job?.last_run).toEqual(run);
  });

  it("tracks the proxy's drift and reads the proxy", () => {
    const proxy = { type: "caddy", admin: "", generated: "", routes: [], unrouted: [], in_sync: true };
    const r = applyEvent(snapshot({ proxy }), event("proxy.drift", {}, { in_sync: false }));
    expect(r.snapshot.proxy?.in_sync).toBe(false);
    expect(r.refresh).toEqual([{ kind: "proxy" }]);
  });
});

describe("loading and losing a server", () => {
  const data = (over: Partial<Loaded> = {}): Loaded => ({ info: info({ last_event_seq: 12 }), system: system(), health: undefined, projects: [project()], deployments: [deployment()], proxy: undefined, observed: [], connections: [], ...over });

  it("marks the server up with its data, resuming after what the load saw and after an event that came first", () => {
    const s = loaded(emptySnapshot(meta()), data(), 1_000);
    expect(s).toMatchObject({ reach: "up", lastSeen: 1_000, lastEventSeq: 12, error: undefined });
    expect(loaded({ ...s, lastEventSeq: 20 }, data(), 2_000).lastEventSeq).toBe(20);
  });

  it("keeps the last data when the agent stops answering, with the reason", () => {
    const s = down(loaded(emptySnapshot(meta()), data(), 1_000), "timed out");
    expect(s).toMatchObject({ reach: "down", error: "timed out", lastSeen: 1_000 });
    expect(s.projects).toHaveLength(1);
  });

  it("replaces or adds a project in order, and removes one", () => {
    const s = snapshot();
    const zed = project({ name: "zed" });
    expect(withProject(s, zed).projects.map((p) => p.name)).toEqual(["shop", "zed"]);
    expect(withProject(withProject(s, zed), project({ name: "shop", enabled: false })).projects[0].enabled).toBe(false);
    expect(withoutProject(s, "shop").projects).toEqual([]);
  });
});

describe("helpers", () => {
  it("merges refreshes by kind and lets a full load cover the rest", () => {
    expect(mergeRefresh([{ kind: "system" }], [{ kind: "system" }, { kind: "project", project: "a" }, { kind: "project", project: "a" }, { kind: "project", project: "b" }])).toEqual([
      { kind: "system" },
      { kind: "project", project: "a" },
      { kind: "project", project: "b" },
    ]);
    expect(mergeRefresh([{ kind: "proxy" }], [{ kind: "all" }])).toEqual([{ kind: "all" }]);
  });

  it("runs at most `limit` at once and keeps the order of the results", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([30, 10, 20, 5, 1], 2, async (ms) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, ms));
      running--;
      return ms * 2;
    });
    expect(out).toEqual([60, 20, 40, 10, 2]);
    expect(peak).toBe(2);
    expect(await mapLimit([], 3, async (x) => x)).toEqual([]);
  });

  it("writes the frames of the browser's stream", () => {
    expect(sseFrame("change", { serverId: "s1", slices: ["services"] })).toBe('event: change\ndata: {"serverId":"s1","slices":["services"]}\n\n');
  });
});
