import { describe, expect, it } from "vitest";
import type { Capability } from "@/contract/types";
import { deployBodyOf, deployInputError, deployModes, deploymentRail, plannedPhases, recentVersions, recipeTriggers, serviceActions } from "@/lib/service-view-core";
import { MIN, NOW, ago, deployment, service } from "./fixtures";

const cap = (name: string, state: "I" | "R"): Capability => ({ family: "trigger", name, state, summary: `${name}.` });
const triggers = { manual: true, push: true, push_branches: ["main"], push_paths: [], pull_request: false };

describe("the recipe", () => {
  it("lights what the service has, leaves the rest inactive and shows reserved capabilities as planned", () => {
    const rows = recipeTriggers(triggers, [cap("push", "I"), cap("tag", "I"), cap("schedule", "R")]);
    expect(rows.map((r) => [r.name, r.state])).toEqual([["push", "active"], ["tag", "inactive"], ["schedule", "planned"]]);
    expect(rows[0].detail).toBe("branches main");
  });
  it("falls back on the implemented triggers when the registry could not be read", () => {
    expect(recipeTriggers(triggers, []).map((r) => r.name)).toEqual(["push", "tag", "pull_request", "workflow"]);
  });
});

describe("the deployment rail", () => {
  const list = [
    deployment({ id: "d1", version: "v1", created_at: ago(30 * MIN), started_at: ago(30 * MIN), finished_at: ago(29 * MIN) }),
    deployment({ id: "d2", version: "v2", created_at: ago(10 * MIN), started_at: ago(10 * MIN), finished_at: ago(9 * MIN) }),
    deployment({ id: "d3", version: "v3", status: "failed", created_at: ago(5 * MIN), started_at: ago(5 * MIN), finished_at: ago(4 * MIN) }),
  ];
  it("lists the newest first and marks the deployment that put the serving version in place", () => {
    const rail = deploymentRail(list, "v2", NOW);
    expect(rail.map((r) => r.id)).toEqual(["d3", "d2", "d1"]);
    expect(rail.map((r) => r.serving)).toEqual([false, true, false]);
    expect(rail[1].href).toBe("/deployments/d2");
  });
  it("marks nothing when no succeeded deployment has the serving version", () => {
    expect(deploymentRail(list, "v3", NOW).some((r) => r.serving)).toBe(false);
    expect(deploymentRail(list, undefined, NOW).some((r) => r.serving)).toBe(false);
  });
  it("offers the versions that ran, newest first, without repeats nor failures", () => {
    expect(recentVersions([...list, deployment({ id: "d4", version: "v2", created_at: ago(MIN) })])).toEqual(["v2", "v1"]);
  });
});

describe("the actions", () => {
  const ctx = { canDeploy: true, otherEnvironments: ["staging"] };
  const byId = (acts: ReturnType<typeof serviceActions>) => Object.fromEntries(acts.map((a) => [a.id, a]));
  it("enables stop and restart of a live service, and explains start", () => {
    const a = byId(serviceActions(service({ previous_version: "v1" }), ctx));
    expect(a.stop.enabled).toBe(true);
    expect(a.restart.enabled).toBe(true);
    expect(a.start).toMatchObject({ enabled: false, note: "It is not stopped." });
    expect(a.rollback.enabled).toBe(true);
    expect(a.promote.enabled).toBe(true);
  });
  it("refuses to start a service the file disabled, and to deploy it", () => {
    const a = byId(serviceActions(service({ state: "stopped", enabled: false }), ctx));
    expect(a.start.enabled).toBe(false);
    expect(a.deploy.enabled).toBe(false);
    expect(a.deploy.note).toMatch(/enabled: false/);
  });
  it("has no run controls for what is not a container", () => {
    expect(serviceActions(service({ kind: "static" }), ctx).map((a) => a.id)).toEqual(["deploy", "rollback", "promote"]);
  });
  it("disables rollback without an earlier version and promote without another environment", () => {
    const a = byId(serviceActions(service(), { canDeploy: true, otherEnvironments: [] }));
    expect(a.rollback.enabled).toBe(false);
    expect(a.promote.enabled).toBe(false);
  });
  it("disables everything, with the read-only reason, for a token that cannot deploy", () => {
    const acts = serviceActions(service({ previous_version: "v1" }), { ...ctx, canDeploy: false });
    expect(acts.every((a) => !a.enabled && a.note !== undefined)).toBe(true);
  });
  it("notes a manual gate on deploy", () => {
    expect(byId(serviceActions(service({ gate: "manual" }), ctx)).deploy.note).toMatch(/an approval before/);
    expect(byId(serviceActions(service({ gate: "manual", approvals: 2, no_self_approval: true }), ctx)).deploy.note).toMatch(/2 approvals by other people/);
    // Rolling back does not wait: the version was approved when it went out.
    expect(byId(serviceActions(service({ gate: "manual", previous_version: "v1" }), ctx)).rollback.note).toBeUndefined();
  });
});

describe("the deploy form", () => {
  it("offers images for a container and versions for the rest", () => {
    expect(deployModes("container")).toEqual(["tag", "digest", "sha"]);
    expect(deployModes("static")).toEqual(["version", "sha"]);
  });
  it("checks what is typed", () => {
    expect(deployInputError("tag", "v1.2.3")).toBeUndefined();
    expect(deployInputError("tag", "a b")).toMatch(/tag/);
    expect(deployInputError("digest", `sha256:${"a".repeat(64)}`)).toBeUndefined();
    expect(deployInputError("digest", "sha256:abc")).toMatch(/digest/);
    expect(deployInputError("sha", "abc12")).toMatch(/commit/);
    expect(deployInputError("version", "  ")).toBe("Say what to deploy.");
  });
  it("builds a body of the one mode, trimmed", () => {
    expect(deployBodyOf("tag", " v2 ")).toEqual({ tag: "v2" });
  });
  it("reads the phases a deployment planned", () => {
    expect(plannedPhases({ steps: [{ name: "build", status: "done" }] }).map((p) => p.name)).toEqual(["build"]);
    expect(plannedPhases(undefined)).toEqual([]);
  });
});
