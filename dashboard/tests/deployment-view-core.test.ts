import { describe, expect, it } from "vitest";
import type { Approval, Deployment, Event } from "@/contract/types";
import { deploymentActions, deploymentFacts, deploymentLayout, mergeEvents, pendingExplanation, sectionsOf, servingAfter, stepRows, waitedSince, whenFact } from "@/lib/deployment-view-core";
import { MIN, NOW, ago, deployment } from "./fixtures";

const full = (over: Partial<Deployment> = {}): Deployment => ({ ...deployment(), steps: [], ...over });
const ev = (seq: number, step?: Event["step"]): Event => ({ seq, time: ago(MIN), level: "info", message: `m${seq}`, ...(step ? { step } : {}) });
const ctx = { canDeploy: true, me: "ana", latest: true, previousVersion: "v1", otherEnvironments: ["staging"] };
const gate = { deployment_id: "d1", requested_at: ago(MIN), needed: 1, approvals: [], self_approval: true };
const ids = (d: Deployment, c = ctx) => deploymentActions(d, c).filter((a) => a.enabled).map((a) => a.id);

describe("the steps", () => {
  it("gives each a label, a status and the time it took; none for a step that did not start", () => {
    const rows = stepRows([{ name: "build", status: "done", started_at: ago(5 * MIN), finished_at: ago(4 * MIN) }, { name: "activate", status: "pending" }], NOW);
    expect(rows[0].took).toBeDefined();
    expect(rows[1].took).toBeUndefined();
    expect(rows[0].label).not.toBe("");
  });
});

describe("a pending deployment", () => {
  it("says what it waits for", () => {
    expect(pendingExplanation({ status: "pending", waiting_for: "approval", env: "production" })).toMatch(/approval.*manual gate/);
    expect(pendingExplanation({ status: "pending", waiting_for: "slot", env: "production" })).toMatch(/slot/);
    expect(pendingExplanation({ status: "succeeded", env: "production" })).toBeUndefined();
  });
});

describe("the facts", () => {
  it("shortens the commit and carries the previous version, actor and error", () => {
    const f = deploymentFacts(full({ commit_sha: "0123456789abcdef", branch: "main", previous_version: "v1", actor: "alice", status: "failed", error: "boom" }), NOW);
    expect(f.commit).toEqual({ short: "0123456", sha: "0123456789abcdef", branch: "main" });
    expect(f).toMatchObject({ previousVersion: "v1", actor: "alice", error: "boom" });
  });
});

describe("the actions", () => {
  it("lets a running deployment be cancelled, and nothing else", () => {
    expect(ids(full({ status: "running" }))).toEqual(["cancel"]);
  });
  it("lets a deployment waiting for approval be approved or rejected, until it is decided", () => {
    const pending = full({ status: "pending", waiting_for: "approval", approval: { ...gate } });
    expect(ids(pending)).toEqual(["cancel", "approve", "reject"]);
    expect(ids({ ...pending, approval: { ...gate, decision: "approved" } })).toEqual(["cancel"]);
  });
  it("does not offer an approval the agent would refuse, and says why", () => {
    const pending = (approval: Partial<Approval>) => full({ status: "pending", waiting_for: "approval", actor: "ana", approval: { ...gate, ...approval } });
    const approve = (d: Deployment, me: string) => deploymentActions(d, { ...ctx, me }).find((a) => a.id === "approve");
    expect(approve(pending({ self_approval: false }), "ana")).toMatchObject({ enabled: false, note: expect.stringContaining("somebody else") });
    expect(approve(pending({ self_approval: false }), "bob")).toMatchObject({ enabled: true });
    expect(approve(pending({ needed: 2, approvals: [{ by: "bob", at: ago(MIN) }] }), "bob")).toMatchObject({ enabled: false, note: expect.stringContaining("have approved") });
    expect(approve(pending({ needed: 2, approvals: [{ by: "bob", at: ago(MIN) }] }), "ana")).toMatchObject({ enabled: true });
    // What approving does: it goes out with the last one only.
    expect(approve(pending({ needed: 3, approvals: [{ by: "bob", at: ago(MIN) }] }), "ana")?.note).toMatch(/one more person/);
    expect(approve(pending({ needed: 2, approvals: [{ by: "bob", at: ago(MIN) }] }), "ana")?.note).toBeUndefined();
    // Rejecting takes one, whoever they are.
    expect(ids(pending({ self_approval: false }))).toEqual(["cancel", "reject"]);
  });
  it("reads an approval of an agent that knows nothing of several people", () => {
    const old = { deployment_id: "d1", requested_at: ago(MIN) } as unknown as Approval;
    expect(ids(full({ status: "pending", waiting_for: "approval", actor: "ana", approval: old }))).toEqual(["cancel", "approve", "reject"]);
    expect(deploymentFacts(full({ approval: old }), NOW).approval).toMatchObject({ needed: 1, votes: [], selfApproval: true });
  });
  it("lets a failed deployment be retried", () => {
    expect(ids(full({ status: "failed" }))).toEqual(["retry"]);
  });
  it("offers rollback and promote on the latest succeeded deployment only", () => {
    expect(ids(full())).toEqual(["retry", "rollback", "promote"]);
    const old = deploymentActions(full(), { ...ctx, latest: false });
    expect(old.find((a) => a.id === "rollback")).toMatchObject({ enabled: false });
    expect(deploymentActions(full(), { ...ctx, previousVersion: undefined, otherEnvironments: [] }).filter((a) => !a.enabled).map((a) => a.id)).toEqual(["rollback", "promote"]);
  });
  it("disables all of it without the right to deploy", () => {
    expect(ids(full(), { ...ctx, canDeploy: false })).toEqual([]);
  });
});

describe("the log", () => {
  it("groups the lines in runs of the same step", () => {
    const s = sectionsOf([ev(1), ev(2, "build"), ev(3, "build"), ev(4, "activate"), ev(5)]);
    expect(s.map((x) => [x.step, x.lines.length])).toEqual([[undefined, 1], ["build", 2], ["activate", 1], [undefined, 1]]);
    expect(s[0].label).toBe("Before the first step");
    expect(s[3].label).toBe("Outcome");
  });
  it("merges a replayed frame without repeating lines, in order", () => {
    expect(mergeEvents([ev(1), ev(2)], [ev(2), ev(4), ev(3)]).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    const held = [ev(1)];
    expect(mergeEvents(held, [ev(1)])).toEqual(held);
  });
});

describe("the page layout and the facts worth showing", () => {
  it("orders by result", () => {
    expect(deploymentLayout(full({ status: "succeeded" }))).toBe("over-good");
    for (const status of ["failed", "rolled_back", "rollback_failed", "cancelled"] as const) expect(deploymentLayout(full({ status }))).toBe("over-bad");
    expect(deploymentLayout(full({ status: "running" }))).toBe("live");
    expect(deploymentLayout(full({ status: "pending", waiting_for: "slot" }))).toBe("live");
    expect(deploymentLayout(full({ status: "pending", waiting_for: "approval", approval: { ...gate } }))).toBe("deciding");
    expect(deploymentLayout(full({ status: "pending", waiting_for: "approval", approval: { ...gate, decision: "approved" } }))).toBe("live");
  });
  it("leaves out what is already said", () => {
    const f = deploymentFacts(full({ version: "v2", previous_version: "v1", serving_version: "v2", created_at: ago(MIN), started_at: ago(MIN) }), NOW);
    expect(servingAfter(f)).toBeUndefined();
    expect(waitedSince(f)).toBeUndefined();
    expect(servingAfter(deploymentFacts(full({ version: "v2", previous_version: "v1", serving_version: "v0" }), NOW))).toBe("v0");
    expect(waitedSince(deploymentFacts(full({ created_at: ago(2 * MIN), started_at: ago(MIN) }), NOW))).toBeDefined();
    expect(whenFact(f).at).toBe(f.startedAt);
  });
});
