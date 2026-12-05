import { describe, expect, it } from "vitest";
import type { AgentUpdate } from "@/contract/types";
import {
  STALL_MS,
  agentUpdateView,
  followRun,
  planFleet,
  refusal,
  runBatch,
  updateOffer,
  type AgentUpdateView,
  type BatchRow,
  type PollResult,
  type Run,
  type StartResult,
} from "@/lib/agent-update-core";

const ready: AgentUpdate = { available: true, state: "idle" };
const offer = (running: string, carried: string | null, update: AgentUpdate | null = ready) => updateOffer({ running, carried, update });

describe("what a server offers for updating its agent", () => {
  it("offers one click when the updater is there and the dashboard carries a newer release", () => {
    expect(offer("v0.7.0", "v0.7.1")).toEqual({ kind: "one-click" });
    expect(offer("v0.7.9", "v0.8.0")).toEqual({ kind: "one-click" });
  });

  it("falls back to the long way when the updater is missing or the server cannot say", () => {
    expect(offer("v0.7.0", "v0.7.1", null)).toEqual({ kind: "legacy", reason: "updater-missing" });
    expect(offer("v0.7.0", "v0.7.1", { available: false, state: "idle" })).toEqual({ kind: "legacy", reason: "updater-missing" });
    // An agent from before v0.7.0 has no updater, whatever answered.
    expect(offer("v0.6.3", "v0.7.0")).toEqual({ kind: "legacy", reason: "updater-missing" });
    // Nothing known about the agent: no one-click.
    expect(offer("", "v0.7.1")).toEqual({ kind: "legacy", reason: "updater-missing" });
    expect(offer("v0.7.0", null)).toEqual({ kind: "legacy", reason: "updater-missing" });
  });

  it("never offers a build between releases, which the agent would refuse", () => {
    expect(offer("v0.7.0", "v0.7.1-4-gabc1234")).toEqual({ kind: "legacy", reason: "not-a-release" });
    expect(offer("v0.7.0", "v0.7.1-rc.1")).toEqual({ kind: "legacy", reason: "not-a-release" });
    expect(offer("v0.7.0", "dev")).toEqual({ kind: "legacy", reason: "not-a-release" });
  });

  it("replaces a running build that is no release (it has no order), and says current or newer when there is nothing to do", () => {
    expect(offer("dev", "v0.7.1")).toEqual({ kind: "one-click" });
    expect(offer("v0.7.1", "v0.7.1")).toEqual({ kind: "current" });
    expect(offer("v0.8.0", "v0.7.1")).toEqual({ kind: "newer-than-dashboard" });
    // Three commits after 0.7.1 is ahead of 0.7.1: no downgrade.
    expect(offer("v0.7.1-3-gabc1234", "v0.7.1")).toEqual({ kind: "newer-than-dashboard" });
  });

  it("says why a request is refused, in words for the page", () => {
    expect(refusal({ kind: "one-click" }, "v0.7.1")).toBeNull();
    expect(refusal({ kind: "newer-than-dashboard" }, "v0.7.1")).toMatch(/downgrade/);
    expect(refusal({ kind: "current" }, "v0.7.1")).toMatch(/already runs v0\.7\.1/);
    expect(refusal({ kind: "legacy", reason: "updater-missing" }, "v0.7.1")).toMatch(/sets up one-click/);
    expect(refusal({ kind: "legacy", reason: "not-a-release" }, "v0.7.1-4-gabc")).toMatch(/not a release/);
  });
});

describe("the progress of a run", () => {
  const run: Run = { target: "v0.7.1", requestedAt: 1_000_000, baseline: "2026-12-01T10:00:00Z" };
  const at = (ms = 0) => run.requestedAt + ms;
  const look = (result: PollResult, now = at(2000)) => agentUpdateView({ run, now, result });
  const status = (over: Partial<AgentUpdate>, version = "v0.7.0"): PollResult => ({ ok: true, update: { available: true, state: "running", from: "v0.7.0", to: "v0.7.1", started_at: "2026-12-05T09:00:00Z", ...over }, version });

  it("waits while the server still holds the status of an earlier run, even a failed one to the same version", () => {
    expect(look(status({ state: "failed", started_at: run.baseline ?? undefined, message: "last week's failure" })).kind).toBe("waiting");
    expect(look({ ok: true, update: ready, version: "v0.7.0" }).kind).toBe("waiting");
  });

  it("names the phase of the run it is following", () => {
    expect(look(status({ phase: "verifying" }))).toMatchObject({ kind: "running", text: "Checking v0.7.1…", polling: true });
    expect(look(status({ phase: "installing" })).text).toBe("Installing v0.7.1…");
    expect(look(status({ phase: "starting" })).text).toBe("Starting v0.7.1…");
    expect(look(status({ phase: "rolling-back" })).text).toMatch(/going back/);
    expect(look(status({ phase: "something-new" })).text).toBe("Updating to v0.7.1: something-new…");
    expect(look(status({ phase: undefined })).text).toBe("Updating to v0.7.1…");
  });

  it("is not a failure when the agent does not answer while it restarts, until the wait runs out", () => {
    expect(look({ ok: false })).toMatchObject({ kind: "restarting", polling: true });
    const stalled = look({ ok: false }, at(STALL_MS + 1));
    expect(stalled).toMatchObject({ kind: "stalled", polling: false });
    expect(stalled.detail).toContain("update.log");
    // A server that answers but never moves is stalled too.
    expect(look(status({ phase: "installing" }), at(STALL_MS + 1)).kind).toBe("stalled");
    expect(look(status({ phase: "installing" }), at(STALL_MS)).kind).toBe("running");
  });

  it("is done only when the agent that answers runs the target", () => {
    expect(look(status({ state: "done", phase: "done" }, "v0.7.0"))).toMatchObject({ kind: "restarting", polling: true });
    expect(look(status({ state: "done", phase: "done" }, "v0.7.1"))).toEqual({ kind: "done", text: "Updated to v0.7.1", polling: false });
    // The agent may report its version without the v.
    expect(look(status({ state: "done", phase: "done" }, "0.7.1")).kind).toBe("done");
  });

  it("believes the running version when the status was lost", () => {
    expect(look({ ok: true, update: ready, version: "v0.7.1" }).kind).toBe("done");
  });

  it("ends a failure with the agent's sentence and where the log is, and does not poll on", () => {
    const failed = look(status({ state: "failed", phase: "installing", message: "The binary is not for this machine." }));
    expect(failed).toMatchObject({ kind: "failed", text: "The agent was not updated: The binary is not for this machine.", polling: false });
    expect(failed.detail).toContain("update/update.log");
    expect(look(status({ state: "failed", message: undefined })).text).toBe("The agent was not updated.");
  });

  it("says that the previous version runs again after a roll back", () => {
    const back = look(status({ state: "rolled_back", phase: "rolling-back", message: "v0.7.1 did not answer its health check." }));
    expect(back).toMatchObject({ kind: "rolled_back", polling: false });
    expect(back.text).toBe("The new version did not start, so v0.7.0 runs again: v0.7.1 did not answer its health check.");
    expect(back.detail).toContain("update.log");
  });

  it("follows a run that was already going when the page opened (no baseline)", () => {
    const resumed: Run = { target: "v0.7.1", requestedAt: 1, baseline: null };
    expect(agentUpdateView({ run: resumed, now: 2, result: status({ phase: "installing" }) }).kind).toBe("running");
    expect(agentUpdateView({ run: resumed, now: 2, result: { ok: true, update: ready, version: "v0.7.0" } }).kind).toBe("waiting");
  });
});

describe("following a run", () => {
  it("polls until it settles, tolerating lost answers, and reports each view", async () => {
    const run: Run = { target: "v0.7.1", requestedAt: 0, baseline: null };
    const running: PollResult = { ok: true, update: { available: true, state: "running", phase: "installing", to: "v0.7.1", started_at: "t1" }, version: "v0.7.0" };
    const done: PollResult = { ok: true, update: { available: true, state: "done", phase: "done", to: "v0.7.1", started_at: "t1" }, version: "v0.7.1" };
    const answers: (PollResult | Error)[] = [running, new Error("network"), { ok: false }, done];
    let now = 0;
    const views: AgentUpdateView[] = [];
    const last = await followRun(run, {
      poll: async () => {
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next ?? { ok: false };
      },
      now: () => now,
      sleep: async (ms) => void (now += ms),
      onView: (v) => views.push(v),
    });
    expect(last.kind).toBe("done");
    expect(views.map((v) => v.kind)).toEqual(["waiting", "running", "restarting", "restarting", "done"]);
    expect(answers).toEqual([]);
  });

  it("stops when it is aborted", async () => {
    const stop = new AbortController();
    let polls = 0;
    const last = await followRun(
      { target: "v0.7.1", requestedAt: 0, baseline: null },
      {
        poll: async () => (polls++, stop.abort(), { ok: false }),
        now: () => 0,
        sleep: async () => {},
        signal: stop.signal,
      },
    );
    expect(polls).toBe(1);
    expect(last.polling).toBe(true);
  });
});

describe("planning the update of the fleet", () => {
  const entry = (name: string, version: string, update: AgentUpdate | null = ready) => ({ id: `id-${name}`, name, version, update });

  it("separates what updates with one click from what needs the long way, and leaves the rest out", () => {
    const plan = planFleet(
      [entry("a", "v0.7.0"), entry("b", "v0.6.2", null), entry("c", "v0.7.1"), entry("d", "v0.8.0"), entry("e", "v0.7.0", { available: false, state: "idle" }), entry("f", "dev")],
      "v0.7.1",
    );
    expect(plan.oneClick.map((s) => s.name)).toEqual(["a", "f"]);
    expect(plan.legacy.map((s) => `${s.name}:${s.reason}`)).toEqual(["b:updater-missing", "e:updater-missing"]);
  });

  it("offers nothing to one click when the dashboard carries a build", () => {
    const plan = planFleet([entry("a", "v0.7.0")], "v0.7.1-2-gabc1234");
    expect(plan.oneClick).toEqual([]);
    expect(plan.legacy).toEqual([{ id: "id-a", name: "a", reason: "not-a-release" }]);
  });
});

describe("updating the servers one after the other", () => {
  const servers = ["a", "b", "c"].map((name) => ({ id: name, name }));
  const accepted = (id: string): StartResult => ({ ok: true, version: "v0.7.1", requestedAt: 1, baseline: `base-${id}` });
  const done: AgentUpdateView = { kind: "done", text: "Updated to v0.7.1", polling: false };

  /** The calls in order, with `outcomes` deciding what each server's start and follow answer. */
  function setup(starts: Record<string, StartResult>, views: Record<string, AgentUpdateView> = {}) {
    const calls: string[] = [];
    const snapshots: BatchRow[][] = [];
    let following = 0;
    const deps = {
      start: async (id: string) => {
        calls.push(`start ${id}`);
        expect(following, "no two servers are updated at once").toBe(0);
        return starts[id] ?? accepted(id);
      },
      follow: async (id: string, run: Run, onView: (v: AgentUpdateView) => void) => {
        calls.push(`follow ${id} from ${run.baseline}`);
        following++;
        await Promise.resolve();
        onView({ kind: "running", text: "Installing v0.7.1…", polling: true });
        following--;
        return views[id] ?? done;
      },
      onChange: (rows: readonly BatchRow[]) => void snapshots.push(rows.map((r) => ({ ...r }))),
    };
    return { calls, deps, snapshots };
  }

  it("updates every server in order, each one finishing before the next starts", async () => {
    const { calls, deps } = setup({});
    const rows = await runBatch(servers, deps);
    expect(calls).toEqual(["start a", "follow a from base-a", "start b", "follow b from base-b", "start c", "follow c from base-c"]);
    expect(rows.map((r) => r.status)).toEqual(["done", "done", "done"]);
  });

  it("stops at the first failure and leaves the later servers as they are", async () => {
    const { calls, deps } = setup({}, { b: { kind: "failed", text: "The agent was not updated: no space left.", polling: false } });
    const rows = await runBatch(servers, deps);
    expect(calls).toEqual(["start a", "follow a from base-a", "start b", "follow b from base-b"]);
    expect(rows.map((r) => r.status)).toEqual(["done", "failed", "not_started"]);
    expect(rows[1].text).toContain("no space left");
    expect(rows[2].text).toMatch(/earlier server/);
  });

  it("treats a roll back as a failure that stops the run", async () => {
    const { calls, deps } = setup({}, { a: { kind: "rolled_back", text: "The new version did not start, so v0.7.0 runs again.", polling: false } });
    const rows = await runBatch(servers, deps);
    expect(calls).toEqual(["start a", "follow a from base-a"]);
    expect(rows.map((r) => r.status)).toEqual(["rolled_back", "not_started", "not_started"]);
  });

  it("skips a busy server with what keeps it busy, and goes on with the next", async () => {
    const { calls, deps } = setup({ a: { ok: false, error: "The agent is busy", code: "busy", busy: ["web is deploying"] } });
    const rows = await runBatch(servers, deps);
    expect(calls).toEqual(["start a", "start b", "follow b from base-b", "start c", "follow c from base-c"]);
    expect(rows[0]).toMatchObject({ status: "skipped", busy: ["web is deploying"] });
    expect(rows[0].text).toMatch(/busy/);
    expect(rows.slice(1).map((r) => r.status)).toEqual(["done", "done"]);
  });

  it("skips a server that has no updater (a race with the page), and stops on any other refusal", async () => {
    const lateGone = setup({ b: { ok: false, error: "This server cannot update its own agent yet.", code: "unavailable" } });
    expect((await runBatch(servers, lateGone.deps)).map((r) => r.status)).toEqual(["done", "skipped", "done"]);
    const locked = setup({ b: { ok: false, error: "This is a sensitive change. Unlock changes first.", code: "refused" } });
    const rows = await runBatch(servers, locked.deps);
    expect(rows.map((r) => r.status)).toEqual(["done", "failed", "not_started"]);
    expect(locked.calls).not.toContain("start c");
  });

  it("counts a request that never reached the dashboard as a failure", async () => {
    const { deps } = setup({});
    const rows = await runBatch(servers, {
      ...deps,
      start: async (id) => {
        if (id === "a") throw new Error("fetch failed");
        return accepted(id);
      },
    });
    expect(rows.map((r) => r.status)).toEqual(["failed", "not_started", "not_started"]);
  });

  it("does not start another server once cancelled, and does not call a server it left updating a failure", async () => {
    const stop = new AbortController();
    const { calls, deps } = setup({});
    const rows = await runBatch(servers, {
      ...deps,
      signal: stop.signal,
      follow: async (id, run, onView) => {
        stop.abort();
        onView({ kind: "running", text: "Installing…", polling: true });
        return { kind: "running", text: "Installing…", polling: true };
      },
    });
    expect(calls).toEqual(["start a"]);
    expect(rows.map((r) => r.status)).toEqual(["updating", "not_started", "not_started"]);
    expect(rows[0].text).toMatch(/goes on with its update/);
  });
});
