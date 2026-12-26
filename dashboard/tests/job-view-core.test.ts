import { describe, expect, it } from "vitest";
import type { JobInfo, JobRun } from "@/contract/types";
import { findJob, JOB_STATES, jobActionLabel, jobHref, jobRows, jobsHref, jobState, noRunsText, runNowBlocked, runToast } from "@/lib/job-view-core";
import { ago, MIN, ref, service } from "./fixtures";

const run = (status: JobRun["status"], over: Partial<JobRun> = {}): JobRun => ({ ...ref("shop", "nightly"), id: "r1", trigger: "schedule", status, started_at: ago(5 * MIN), ...over });
const job = (name: string, info: Partial<JobInfo> = {}, over: Parameters<typeof service>[0] = {}) =>
  service({ service: name, kind: "job", job: { schedule: "0 3 * * *", timezone: "UTC", action: "run", paused: false, ...info }, ...over });
const projects = (...services: ReturnType<typeof service>[]) => [{ services }];

describe("where a job stands", () => {
  it("says a switched-off or paused job before anything about its runs", () => {
    expect(jobState(job("a", { last_run: run("failed") }, { enabled: false }))).toBe("disabled");
    expect(jobState(job("a", { paused: true, last_run: run("failed") }))).toBe("paused");
  });

  it("follows the last run", () => {
    expect(jobState(job("a", { last_run: run("running") }))).toBe("running");
    expect(jobState(job("a", { last_run: run("failed") }))).toBe("failed");
    expect(jobState(job("a", { last_run: run("missed") }))).toBe("missed");
    expect(jobState(job("a", { last_run: run("succeeded") }))).toBe("ok");
    expect(jobState(job("a", { last_run: run("skipped") }))).toBe("ok");
  });

  it("tells a job that never ran from one that only runs on demand", () => {
    expect(jobState(job("a"))).toBe("never");
    expect(jobState(job("a", { schedule: undefined }))).toBe("on-demand");
    expect(jobState(service({ kind: "job" }))).toBe("never");
  });

  it("asks for a deployment before a job that runs the project's code can run", () => {
    const plan = { line: 1, steps: [], before_build: [], before_activate: [], after_activate: [], publish: [], build: { preset: "python", database: false } };
    const [unbuilt] = jobRows(projects(job("a", {}, { plan, version: undefined })));
    expect(unbuilt).toMatchObject({ state: "unbuilt", built: true });
    expect(runNowBlocked(unbuilt)).toContain("deploy it first");
    const [built] = jobRows(projects(job("a", { schedule: undefined }, { plan, version: "keelson-local/shop-a:1" })));
    expect(built.state).toBe("on-demand");
    expect(runNowBlocked(built)).toBeNull();
  });

  it("has a badge for every state", () => {
    for (const state of ["unbuilt", "failed", "missed", "running", "never", "ok", "on-demand", "paused", "disabled"] as const) expect(JOB_STATES[state].label).not.toBe("");
  });
});

describe("the rows of a server's jobs", () => {
  const list = projects(service({ service: "web" }), job("zeta", { last_run: run("succeeded") }), job("alpha", { last_run: run("failed") }), job("beta", { paused: true }), job("gamma", { last_run: run("failed") }));

  it("lists only the services of kind job, the ones that need a look first, then by reference", () => {
    expect(jobRows(list).map((r) => r.ref.service)).toEqual(["alpha", "gamma", "zeta", "beta"]);
  });

  it("carries what the page shows of each", () => {
    const [first] = jobRows(projects(job("a", { next_run: "2026-11-21T03:00:00Z", timezone: "Europe/Paris", action: "http" })));
    expect(first).toMatchObject({ schedule: "0 3 * * *", timezone: "Europe/Paris", action: "http", paused: false, nextRun: "2026-11-21T03:00:00Z", state: "never" });
  });

  it("finds a job by its reference, and nothing for a service that is not one", () => {
    expect(findJob(list, ref("shop", "alpha"))?.state).toBe("failed");
    expect(findJob(list, ref("shop", "web"))).toBeUndefined();
    expect(findJob(list, ref("shop", "alpha", "staging"))).toBeUndefined();
  });
});

describe("addresses", () => {
  it("escapes the whole reference as one segment", () => {
    expect(jobsHref("s 1")).toBe("/servers/s%201/jobs");
    expect(jobHref("s1", ref("shop", "nightly"))).toBe("/servers/s1/jobs/shop%2Fnightly%40production");
  });

  it("points a run at its anchor", () => {
    expect(jobHref("s1", ref("shop", "nightly"), "r7")).toBe("/servers/s1/jobs/shop%2Fnightly%40production?run=r7#run-r7");
  });

  it("opens the toast on the run's output", () => {
    const t = runToast("s1", ref("shop", "nightly"), "r7");
    expect(t).toMatchObject({ title: "Run started", description: "shop/nightly@production", action: { label: "View output", href: jobHref("s1", ref("shop", "nightly"), "r7") } });
    expect(t.duration).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("what Run now says", () => {
  it("is offered unless the job is off or already running", () => {
    expect(runNowBlocked({ state: "ok", service: job("a") })).toBeNull();
    expect(runNowBlocked({ state: "paused", service: job("a") })).toBeNull();
    expect(runNowBlocked({ state: "disabled", service: job("a") })).toMatch(/switched off/);
    expect(runNowBlocked({ state: "running", service: job("a") })).toMatch(/already going/);
  });

  it("explains an empty list of runs", () => {
    expect(noRunsText({ state: "paused", schedule: "0 3 * * *" })).toMatch(/paused/);
    expect(noRunsText({ state: "disabled" })).toMatch(/switched off/);
    expect(noRunsText({ state: "never", schedule: "0 3 * * *" })).toMatch(/next scheduled time/);
    expect(noRunsText({ state: "on-demand" })).toMatch(/only runs when you start it/);
  });

  it("names the action in words", () => {
    expect(jobActionLabel("host")).toBe("Command on the host");
    expect(jobActionLabel("backup")).toBe("Database backup");
  });
});
