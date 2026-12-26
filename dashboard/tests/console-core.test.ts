import { describe, expect, it } from "vitest";
import { attentionItems } from "@/lib/attention-core";
import { bulkTargets, consoleAlarms, consoleOperations, consoleUnits, firstUnit, grouped, lastFailure, matches, operationText, shows } from "@/lib/console-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { commitKey } from "@/lib/github-core";
import type { HandoffRow } from "@/lib/handoff-core";
import { ago, deployment, HOUR, meta, MIN, NOW, project, service, snapshot } from "./fixtures";

const read = (...snapshots: ServerSnapshot[]) => {
  const items = attentionItems(snapshots, NOW);
  const units = consoleUnits(snapshots, items, true);
  return { units, alarms: consoleAlarms(items, units), operations: consoleOperations(snapshots, NOW) };
};
const names = (units: readonly { key: string }[]) => units.map((u) => u.key);

const two = [
  snapshot({ server: meta({ id: "s2", name: "zeta" }), projects: [project({ services: [service({ service: "api", state: "down", state_reason: "exit code 1" }), service()] })] }),
  snapshot({ server: meta({ id: "s1", name: "alpha" }), projects: [project({ services: [service({ env: "staging", hosts: ["staging.shop.dev"] }), service(), service({ service: "old", state: "stopped" })] })] }),
];

describe("the board of the console", () => {
  it("keeps every line where it is whatever its state: by server, project, service, with production before the other environments", () => {
    const order = ["s1:shop/old@production", "s1:shop/web@production", "s1:shop/web@staging", "s2:shop/api@production", "s2:shop/web@production"];
    expect(names(read(...two).units)).toEqual(order);
    const fine = two.map((s) => ({ ...s, projects: s.projects.map((p) => ({ ...p, services: p.services.map((v) => ({ ...v, state: "live" as const })) })) }));
    expect(names(read(...fine).units)).toEqual(order);
  });

  it("groups them by server or by project", () => {
    const { units } = read(...two);
    expect(grouped(units, "server").map((g) => [g.name, g.units.length])).toEqual([["alpha", 3], ["zeta", 2]]);
    expect(grouped(units, "project").map((g) => [g.name, g.units.length])).toEqual([["shop", 5]]);
  });

  it("filters on every word, over the name, the environment, the server and the hosts", () => {
    const { units } = read(...two);
    expect(names(units.filter((u) => matches(u, "WEB alpha")))).toEqual(["s1:shop/web@production", "s1:shop/web@staging"]);
    expect(names(units.filter((u) => matches(u, "staging.shop")))).toEqual(["s1:shop/web@staging"]);
    expect(units.filter((u) => matches(u, "web nowhere"))).toEqual([]);
  });

  it("keeps apart what needs a look, what moves and what was stopped on purpose", () => {
    const { units } = read(...two);
    const moving = new Set(["s1:shop/web@staging"]);
    expect(names(units.filter((u) => shows(u, "attention", moving)))).toEqual(["s2:shop/api@production"]);
    expect(names(units.filter((u) => shows(u, "moving", moving)))).toEqual(["s1:shop/web@staging"]);
    expect(names(units.filter((u) => shows(u, "stopped", moving)))).toEqual(["s1:shop/old@production"]);
  });

  it("does not claim a state for a server that does not answer, nor lets anything be done there", () => {
    const { units } = read({ ...two[1], reach: "down", error: "timed out" });
    expect(units).toHaveLength(3);
    expect(units.every((u) => !u.reachable && !u.canDeploy && u.view.label === "Can't tell")).toBe(true);
    expect(bulkTargets(units, "restart")).toEqual([]);
  });

  it("leaves out what a machine only builds for another", () => {
    expect(read(snapshot({ projects: [project({ services: [service(), service({ service: "built", build_only: true })] })] })).units).toHaveLength(1);
  });
});

describe("the alarms", () => {
  it("are tied to the unit they are about, and carry nothing of the server but its name", () => {
    const { alarms } = read(...two);
    expect(alarms).toHaveLength(1);
    expect(alarms[0]).toMatchObject({ unit: "s2:shop/api@production", item: { severity: "critical" } });
    expect(alarms[0].item.server).toEqual({ id: "s2", name: "zeta" });
  });

  it("name no unit when they are about a server", () => {
    const { alarms } = read({ ...two[1], reach: "down", error: "timed out" });
    expect(alarms.map((a) => a.unit)).toEqual([undefined]);
  });
});

describe("the operations", () => {
  const moving = snapshot({
    deployments: [
      deployment({ id: "old", created_at: ago(30 * HOUR), started_at: ago(30 * HOUR), finished_at: ago(30 * HOUR) }),
      deployment({ id: "done", version: "acme/web:v2", started_at: ago(MIN) }),
      deployment({ id: "live", env: "staging", status: "running", version: "acme/web:v3", previous_version: "acme/web:v2", started_at: ago(5 * MIN), finished_at: undefined }),
      deployment({ id: "gate", status: "pending", waiting_for: "approval", started_at: undefined, created_at: ago(40 * HOUR), finished_at: undefined }),
    ],
  });

  it("are what is under way, then what ended, each newest first and however old", () => {
    const { operations } = read(moving);
    expect(operations.map((o) => [o.id, o.live])).toEqual([["live", true], ["gate", true], ["done", false], ["old", false]]);
    expect(operations[0]).toMatchObject({ unit: "s1:shop/web@staging", from: "v2", version: "v3" });
    expect(operations[1].waitingFor).toBe("approval");
    expect(operationText(operations[0])).toBe("Deploying shop/web@staging");
  });

  it("fold what publishes itself over and over into its latest, and never what failed", () => {
    const watched = (id: string, minutes: number, over = {}) => deployment({ id, trigger: "watch", version: "20261120T115000Z-local", started_at: ago(minutes * MIN), ...over });
    const { operations } = read(snapshot({ deployments: [watched("w3", 1), watched("w2", 5, { status: "failed" }), watched("w1", 9), deployment({ id: "p1", trigger: "push", started_at: ago(20 * MIN) })] }));
    expect(operations.map((o) => [o.id, o.more])).toEqual([["w3", 1], ["w2", undefined], ["p1", undefined]]);
    expect(operations[0]).toMatchObject({ by: "changed files", version: "20261120T115000Z-local" });
  });

  it("name the commit and who started it", () => {
    const sha = "c".repeat(40);
    const s = snapshot({ projects: [project({ source: { repo: "acme/shop", hosts: [] }, services: [service({ version: `keelson-local/web:${sha}` })] })], deployments: [deployment({ version: `keelson-local/web:${sha}`, trigger: "api", actor: "token:claude" })] });
    const commits = { [commitKey("acme/shop", sha)]: { message: "Fix the cart", author: "nora", date: "" } };
    expect(consoleOperations([s], NOW, { commits })[0]).toMatchObject({ title: "Fix the cart", by: "claude" });
    expect(consoleUnits([s], [], true, commits)[0]).toMatchObject({ commit: { title: "Fix the cart", author: "nora" }, changedBy: "claude" });
  });

  it("say nothing of a server that does not answer", () => {
    expect(read({ ...moving, reach: "down" }).operations).toEqual([]);
  });
});

describe("a change built on another server", () => {
  const row = (over: Partial<HandoffRow>): HandoffRow => ({
    id: "h-1", createdAt: NOW - 5 * MIN, updatedAt: NOW - MIN, servingServerId: "s1", servingServerName: "prod", builderServerId: "b1", builderServerName: "mac",
    project: "shop", service: "web", env: "production", sha: "a".repeat(40), branch: "main", committedAt: null, trigger: "push", actor: "github-webhook",
    status: "building", builderDeploymentId: "b-1", version: null, servingDeploymentId: null, error: null, requestKey: null, ...over,
  });
  const servers = (own: Parameters<typeof deployment>[0][] = []) => [
    snapshot({ server: meta({ id: "s1", name: "prod" }), projects: [project({ services: [service({ build_on: "mac" })] })], deployments: own.map((d) => deployment(d)) }),
    snapshot({ server: meta({ id: "b1", name: "mac" }), projects: [project({ services: [service({ build_only: true })] })], deployments: [deployment({ id: "b-1", status: "running", finished_at: undefined })] }),
  ];
  const shown = (handoffs: HandoffRow[], own?: Parameters<typeof deployment>[0][]) => consoleOperations(servers(own), NOW, { handoffs });

  it("is one line of the service it is for while it builds, with the commit that waits behind it", () => {
    const out = shown([row({ id: "h-2", status: "waiting", sha: "b".repeat(40), builderDeploymentId: null }), row({})]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: "h-1", unit: "s1:shop/web@production", live: true, by: "a push", log: { serverId: "b1", id: "b-1" }, elsewhere: { builder: "mac", phase: "building" }, next: { version: "bbbbbbb" } });
  });

  it("is still one line once it is a deployment of the server that runs it, which began with its build", () => {
    const out = shown([row({ status: "deploying", servingDeploymentId: "d-9" })], [{ id: "d-9", status: "running", finished_at: undefined, started_at: ago(MIN) }]);
    expect(out.map((o) => o.id)).toEqual(["d-9"]);
    expect(out[0].startedAt).toBe(ago(5 * MIN));
  });

  it("is what the panel explains when it failed, until something newer went well", () => {
    const failed = row({ status: "failed", error: "The build failed: exit code 1." });
    expect(lastFailure(shown([failed]), "s1:shop/web@production")).toMatchObject({ id: "h-1", failed: true, error: "The build failed: exit code 1." });
    expect(lastFailure(shown([failed], [{ id: "d-9", started_at: ago(MIN) }]), "s1:shop/web@production")).toBeUndefined();
  });

  it("is not told when it was cancelled or replaced: it changed nothing", () => {
    expect(shown([row({ status: "cancelled" })])).toEqual([]);
  });
});

describe("what the console opens on", () => {
  it("is the most urgent alarm, else what is under way, else the first line", () => {
    const first = (...s: ServerSnapshot[]) => {
      const { units, alarms, operations } = read(...s);
      return firstUnit(units, alarms, operations);
    };
    expect(first(...two)).toBe("s2:shop/api@production");
    const calm = project({ services: [service({ service: "api" }), service()] });
    expect(first(snapshot({ projects: [calm], deployments: [deployment({ status: "running", finished_at: undefined })] }))).toBe("s1:shop/web@production");
    expect(first(snapshot({ projects: [calm] }))).toBe("s1:shop/api@production");
    expect(first()).toBeUndefined();
  });
});

describe("the same action on several", () => {
  it("goes to the ones that can take it: a stopped one starts, a running one restarts or stops, a read-only server takes nothing", () => {
    const { units } = read(...two);
    expect(names(bulkTargets(units, "start"))).toEqual(["s1:shop/old@production"]);
    expect(names(bulkTargets(units, "restart"))).not.toContain("s1:shop/old@production");
    expect(bulkTargets(units, "restart").length).toBeGreaterThan(0);
    expect(bulkTargets(read(snapshot({ server: meta({ canDeploy: false }) })).units, "stop")).toEqual([]);
  });
});
