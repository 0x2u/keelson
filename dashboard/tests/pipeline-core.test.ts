import { describe, expect, it } from "vitest";
import type { Deployment, Step } from "@/contract/types";
import type { HandoffEvent, HandoffRow } from "@/lib/handoff-core";
import { focusedJob, pipelineOf, type Located } from "@/lib/pipeline-core";
import { deployment } from "./fixtures";

const T0 = Date.parse("2026-12-04T13:00:00Z");
const at = (s: number): string => new Date(T0 + s * 1000).toISOString();
const NOW = T0 + 3600 * 1000;

const step = (name: Step["name"], status: Step["status"], from?: number, to?: number): Step => ({ name, status, ...(from !== undefined ? { started_at: at(from) } : {}), ...(to !== undefined ? { finished_at: at(to) } : {}) });

function located(server: string, over: Partial<Deployment>): Located {
  return { serverId: server, serverName: server, deployment: { ...deployment(), steps: [], ...over } as Deployment };
}

const SHA = "c364eba8119c4964443404e796a0a6f5dee8193f";

/** A commit of misterdoudou/web built on humand and deployed on msdd, as the records said on the 4th of December. */
function handoff(over: Partial<HandoffRow> = {}): HandoffRow {
  return {
    id: "h-0123456789ab",
    createdAt: T0,
    updatedAt: T0 + 500_000,
    servingServerId: "msdd",
    servingServerName: "msdd",
    builderServerId: "humand",
    builderServerName: "humand",
    project: "misterdoudou",
    service: "web",
    env: "production",
    sha: SHA,
    branch: "main",
    committedAt: null,
    trigger: "push",
    actor: "octocat",
    requestKey: null,
    builderDeploymentId: "b1",
    servingDeploymentId: "s1",
    version: `keelson-local/misterdoudou:${SHA}`,
    status: "done",
    error: null,
    ...over,
  };
}

const builder = located("humand", {
  id: "b1",
  project: "misterdoudou",
  service: "web",
  started_at: at(0),
  finished_at: at(385),
  version: `keelson-local/misterdoudou:${SHA}`,
  steps: [step("source", "done", 0, 1), step("before_build", "skipped"), step("build", "done", 1, 385), step("before_activate", "skipped"), step("activate", "skipped")],
});

const serving = located("msdd", {
  id: "s1",
  project: "misterdoudou",
  service: "web",
  commit_sha: SHA,
  branch: "main",
  created_at: at(402),
  started_at: at(402),
  finished_at: at(485),
  version: `keelson-local/misterdoudou:${SHA}`,
  steps: [
    step("source", "skipped"),
    step("before_build", "skipped"),
    step("build", "done", 402, 402),
    step("before_activate", "done", 402, 420),
    step("activate", "done", 420, 440),
    step("verify", "done", 440, 445),
    step("live", "done", 445, 485),
  ],
});

describe("a commit built on another server", () => {
  it("is one pipeline: build where it was built, the transfer between the two, the roll out where it runs", () => {
    const p = pipelineOf({ serving, builder, handoff: handoff(), push: { repo: "0x2u/misterdoudou", branch: "main", sha: SHA, at: T0 - 2000 } }, NOW);
    expect(p.jobs.map((j) => [j.key, j.where, j.view.label, j.took])).toEqual([
      ["build", "humand", "Succeeded", "6 min 25 s"],
      ["transfer", "humand → msdd", "Succeeded", "17 s"],
      ["rollout", "msdd", "Succeeded", "1 min 23 s"],
    ]);
    // The roll out keeps the steps that put the image in service; the build is the builder's.
    expect(p.jobs[2].steps.map((s) => s.name)).toEqual(["before_activate", "activate", "verify", "live"]);
    expect(p.jobs[0].log).toMatchObject({ serverId: "humand", deploymentId: "b1" });
    expect(p.jobs[2].log).toMatchObject({ serverId: "msdd", deploymentId: "s1" });
    expect(p).toMatchObject({ id: "s1", trigger: "Push to main", took: "8 min 5 s", commit: { short: "c364eba", url: `https://github.com/0x2u/misterdoudou/commit/${SHA}` } });
  });

  it("times the transfer by its own lines and shows them in sections by phase", () => {
    const line = (seq: number, s: number, phase: HandoffEvent["phase"], message: string): HandoffEvent => ({ seq, at: T0 + s * 1000, phase, level: "info", message });
    const handoffLog = [line(1, 0, "build", "Asked humand to build c364eba"), line(2, 385, "build", "humand built it."), line(3, 390, "transfer", "Asking humand for it."), line(4, 391, "transfer", "humand sends 1.2 GiB"), line(5, 400, "transfer", "msdd received it"), line(6, 402, "deploy", "msdd started deployment s1")];
    const p = pipelineOf({ serving, builder, handoff: handoff(), handoffLog }, NOW);
    expect(p.jobs[1].took).toBe("10 s");
    expect(p.jobs[1].log).toMatchObject({ kind: "handoff", live: false });
    const sections = p.jobs[1].log?.kind === "handoff" ? p.jobs[1].log.sections : [];
    expect(sections.map((s) => [s.label, s.lines.length])).toEqual([
      ["Build on humand", 2],
      ["Transfer to msdd", 3],
      ["Hand over to msdd", 1],
    ]);
    expect(sections[1].lines[0]).toEqual({ seq: 3, time: at(390), level: "info", message: "Asking humand for it." });
  });

  it("is shown while it builds, before the server that runs the service has a deployment", () => {
    const building = located("humand", { ...builder.deployment, status: "running", finished_at: undefined, steps: [step("source", "done", 0, 1), step("build", "running", 1)] });
    const p = pipelineOf({ builder: building, handoff: handoff({ status: "building", servingDeploymentId: null }) }, NOW);
    expect(p.live).toBe(true);
    expect(p.id).toBe("h-0123456789ab");
    expect(p.jobs.map((j) => [j.key, j.view.label, j.reached])).toEqual([
      ["build", "Building", true],
      ["transfer", "Not started", false],
      ["rollout", "Not started", false],
    ]);
    expect(focusedJob(p.jobs)?.key).toBe("build");
  });

  it("says where it stopped when the image could not cross", () => {
    const p = pipelineOf({ builder, handoff: handoff({ status: "failed", servingDeploymentId: null, error: "the transfer failed: connection reset" }) }, NOW);
    expect(p.view.label).toBe("Failed");
    expect(p.jobs[1]).toMatchObject({ key: "transfer", view: { tone: "danger" }, note: "the transfer failed: connection reset" });
    expect(focusedJob(p.jobs)?.key).toBe("transfer");
    expect(p.error).toBe("the transfer failed: connection reset");
  });
});

describe("a deployment on one server", () => {
  it("cuts a build from source into a build and a roll out on the same server", () => {
    const d = located("vps", {
      steps: [step("source", "done", 0, 2), step("before_build", "skipped"), step("build", "done", 2, 60), step("before_activate", "skipped"), step("activate", "failed", 60, 70), step("verify", "pending")],
      status: "rolled_back",
      error: "health check failed",
    });
    const p = pipelineOf({ serving: d }, NOW);
    expect(p.jobs.map((j) => [j.key, j.where, j.view.tone])).toEqual([
      ["build", "vps", "success"],
      ["rollout", "vps", "warning"],
    ]);
    expect(p.jobs[0].steps.map((s) => s.name)).toEqual(["source", "build"]);
    expect(p.jobs[1].steps.map((s) => s.name)).toEqual(["activate", "verify"]);
    expect(focusedJob(p.jobs)?.key).toBe("rollout");
  });

  it("is only a roll out when the version already existed (an image tag, a rollback)", () => {
    const d = located("vps", { trigger: "rollback", steps: [step("source", "skipped"), step("build", "skipped"), step("activate", "done", 0, 5)] });
    const p = pipelineOf({ serving: d }, NOW);
    expect(p.jobs.map((j) => j.key)).toEqual(["rollout"]);
    expect(p.jobs[0].steps.map((s) => s.name)).toEqual(["activate"]);
  });

  it("opens the job asked for", () => {
    const p = pipelineOf({ serving: located("vps", { steps: [step("build", "done", 0, 1), step("activate", "done", 1, 2)] }) }, NOW);
    expect(focusedJob(p.jobs, "build")?.key).toBe("build");
    expect(focusedJob(p.jobs, "nope")?.key).toBe("rollout");
  });
});
