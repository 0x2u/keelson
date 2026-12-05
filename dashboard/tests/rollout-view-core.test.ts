import { describe, expect, it } from "vitest";
import type { Deployment, Rollout, RolloutEvent, RolloutSlot, RolloutWatch } from "@/contract/types";
import { phaseProgress, rolloutView } from "@/lib/rollout-view-core";

// Roll outs as the agent records them (agent/internal/deploy/rollout.go), at a moment of their life.

const T0 = Date.parse("2026-12-05T10:00:00Z");
const at = (s: number): string => new Date(T0 + s * 1000).toISOString();

const slot = (container: string, state: RolloutSlot["state"], port?: number): RolloutSlot => ({ container, version: `ghcr.io/x/web:${container}`, state, since: at(0), ...(port ? { host_port: port } : {}) });
const tr = (s: number, event: RolloutEvent, over: { percent?: number; detail?: string } = {}) => ({ at: at(s), event, ...over });
const watch = (over: Partial<RolloutWatch> = {}): RolloutWatch => ({ status: "pending", duration_seconds: 30, percent: 100, rounds: 0, checks: [], ...over });

function switching(over: Partial<Rollout> = {}): Rollout {
  return {
    strategy: "switch",
    order: "start_first",
    routed: true,
    previous: slot("web-a", "standby", 3001),
    new: slot("web-b", "serving", 3002),
    traffic: { to: "new", percent: 100, since: at(4) },
    health: { status: "passed", timeout_seconds: 90, started_at: at(1), finished_at: at(3), checks: [{ name: "container", status: "passed", attempts: 3, last: "running for 2s" }, { name: "http://127.0.0.1:3002/health", status: "passed", attempts: 1, last: "passes" }] },
    canary: [],
    drain: { status: "passed", duration_seconds: 5, started_at: at(4), finished_at: at(9) },
    soak: watch({ status: "running", started_at: at(9), rounds: 3, checks: [{ name: "container", status: "passed", attempts: 3 }, { name: "/health", status: "passed", attempts: 3 }] }),
    transitions: [tr(1, "new_started"), tr(3, "new_healthy"), tr(4, "traffic_new", { percent: 100 }), tr(4, "drain_started"), tr(9, "drain_ended"), tr(9, "soak_started")],
    ...over,
  };
}

const running = (rollout?: Rollout): Pick<Deployment, "rollout" | "status"> => ({ status: "running", ...(rollout ? { rollout } : {}) });

describe("a blue/green roll out", () => {
  it("shows both containers with their ports and the traffic on the new one", () => {
    const v = rolloutView(running(switching()))!;
    expect(v.strategy).toBe("Blue/green");
    expect(v.slots.map((s) => [s.key, s.container, s.port, s.view.label, s.share])).toEqual([
      ["previous", "web-a", 3001, "Standby", 0],
      ["new", "web-b", 3002, "Serving", 100],
    ]);
    expect(v.traffic.label).toBe("All visitors on the new version");
  });

  it("counts the health checks that passed against those needed", () => {
    const v = rolloutView(running(switching({ health: { status: "running", timeout_seconds: 90, started_at: at(1), checks: [{ name: "container", status: "passed", attempts: 2 }, { name: "http probe", status: "running", attempts: 4, last: "answered 503" }] } })))!;
    expect(v.health).toMatchObject({ passed: 1, needed: 2, view: { label: "In progress", live: true } });
    expect(v.health!.checks[1]).toMatchObject({ last: "answered 503", attempts: 4 });
  });

  it("lists the drain then the soak, the soak live with its rounds", () => {
    const v = rolloutView(running(switching()))!;
    expect(v.phases.map((p) => [p.label, p.view.label, p.live])).toEqual([
      ["Drain", "Done", false],
      ["Soak", "In progress", true],
    ]);
    expect(v.phases[1].note).toBe("3 rounds of checks passed");
  });

  it("puts each transition at its time since the first", () => {
    const v = rolloutView(running(switching()))!;
    expect(v.timeline.map((t) => t.offset)).toEqual(["+0 s", "+2 s", "+3 s", "+3 s", "+8 s", "+8 s"]);
    expect(v.timeline[2].label).toBe("Traffic switched to the new version");
    expect(v.outcome).toBeUndefined();
  });

  it("says how it ended once the deployment is over, and nothing pulses any more", () => {
    const done = switching({ previous: slot("web-a", "stopped", 3001), soak: watch({ status: "passed", started_at: at(9), finished_at: at(39), rounds: 11 }) });
    const v = rolloutView({ status: "succeeded", rollout: done })!;
    expect(v.outcome).toEqual({ label: "The new version serves", tone: "success" });
    expect(v.live).toBe(false);
    expect(v.slots.every((s) => !s.view.live)).toBe(true);
  });

  it("calls a part the record left running in a finished deployment interrupted", () => {
    const v = rolloutView({ status: "failed", rollout: switching() })!;
    expect(v.phases[1]).toMatchObject({ view: { label: "Interrupted" }, live: false });
  });
});

describe("a rollback", () => {
  it("shows the traffic back on the previous container and why the new one failed", () => {
    const back = switching({
      previous: slot("web-a", "serving", 3001),
      new: slot("web-b", "failed", 3002),
      traffic: { to: "previous", percent: 0, since: at(20) },
      soak: watch({ status: "failed", started_at: at(9), finished_at: at(19), rounds: 2, error: "the new container exited with code 137" }),
      transitions: [tr(1, "new_started"), tr(3, "new_healthy"), tr(4, "traffic_new", { percent: 100 }), tr(9, "soak_started"), tr(19, "soak_failed"), tr(19, "new_failed", { detail: "the new container exited with code 137" }), tr(20, "traffic_previous"), tr(21, "new_removed")],
    });
    const v = rolloutView({ status: "rolled_back", rollout: back })!;
    expect(v.slots.map((s) => [s.view.label, s.share])).toEqual([
      ["Serving", 100],
      ["Failed", 0],
    ]);
    expect(v.phases.find((p) => p.key === "soak")).toMatchObject({ view: { label: "Failed" }, note: "the new container exited with code 137" });
    expect(v.timeline.find((t) => t.detail)?.label).toBe("New version failed");
    expect(v.timeline.at(-2)).toMatchObject({ label: "Traffic back on the previous version", tone: "warning" });
    expect(v.outcome).toEqual({ label: "The previous version serves again", tone: "warning" });
  });
});

describe("a canary", () => {
  it("shares the traffic and plans every step", () => {
    const canary = switching({
      previous: slot("web-a", "serving", 3001),
      traffic: { to: "split", percent: 10, since: at(4) },
      canary: [watch({ percent: 10, duration_seconds: 60, status: "running", started_at: at(4) }), watch({ percent: 50, duration_seconds: 60 })],
      drain: { status: "pending", duration_seconds: 5 },
      soak: watch(),
      transitions: [tr(1, "new_started"), tr(3, "new_healthy"), tr(4, "traffic_split", { percent: 10 })],
    });
    const v = rolloutView(running(canary))!;
    expect(v.slots.map((s) => s.share)).toEqual([90, 10]);
    expect(v.traffic.label).toBe("Canary: 10% of the visitors on the new version, 90% on the previous one");
    expect(v.phases.map((p) => [p.label, p.view.label])).toEqual([
      ["Canary 10%", "In progress"],
      ["Canary 50%", "Not started"],
      ["Drain", "Not started"],
      ["Soak", "Not started"],
    ]);
    expect(v.timeline.at(-1)!.label).toBe("Canary: 10% of the visitors on the new version");
  });
});

describe("a replacement in place", () => {
  it("shows the gap when nothing serves", () => {
    const gap: Rollout = {
      strategy: "replace",
      order: "stop_first",
      routed: false,
      previous: slot("worker", "stopped"),
      new: slot("worker-new", "starting"),
      traffic: { to: "none", percent: 0, since: at(1) },
      canary: [],
      transitions: [tr(0, "previous_stopped"), tr(1, "traffic_none"), tr(1, "new_started")],
    };
    const v = rolloutView(running(gap))!;
    expect(v.strategy).toBe("Replace, stop first");
    expect(v.slots.map((s) => s.share)).toEqual([0, 0]);
    expect(v.traffic.label).toBe("No container runs the service");
    expect(v.phases).toEqual([]);
    expect(v.timeline[1]).toMatchObject({ label: "Nothing serves until the new container is up", tone: "warning" });
  });

  it("has only the new container on a first deployment", () => {
    const first: Rollout = { strategy: "replace", order: "stop_first", routed: false, new: slot("worker", "serving"), traffic: { to: "new", percent: 100, since: at(2) }, canary: [], transitions: [tr(0, "new_started"), tr(1, "new_healthy"), tr(2, "traffic_new", { percent: 100 })] };
    const v = rolloutView({ status: "succeeded", rollout: first })!;
    expect(v.slots.map((s) => s.key)).toEqual(["new"]);
    expect(v.timeline[2].label).toBe("The new container took over");
  });
});

describe("a deployment without a roll out", () => {
  it("shows nothing: before the activation, another kind, or recorded before the agent kept it", () => {
    expect(rolloutView(running())).toBeUndefined();
    expect(rolloutView({ status: "succeeded" })).toBeUndefined();
  });
});

describe("the progress of a timed part", () => {
  it("follows the clock while it runs and stops at its duration", () => {
    const p = { startedAt: at(0), durationSeconds: 30 };
    expect(phaseProgress(p, T0 + 12_000)).toEqual({ elapsed: 12, fraction: 0.4 });
    expect(phaseProgress(p, T0 + 90_000)).toEqual({ elapsed: 30, fraction: 1 });
    expect(phaseProgress({ durationSeconds: 30 }, T0)).toEqual({ elapsed: 0, fraction: 0 });
  });

  it("keeps where a failed part stopped", () => {
    expect(phaseProgress({ startedAt: at(0), finishedAt: at(6), durationSeconds: 30 }, T0 + 90_000)).toEqual({ elapsed: 6, fraction: 0.2 });
  });
});
