import { describe, expect, it } from "vitest";
import type { Issue } from "@/contract/types";
import { countServices, environmentState, groupProjects, nextJob, planPromotion, previewsOf, projectServices, servingVersion, soleService, versionMatrix, worstState } from "@/lib/projects-core";
import { HOUR, NOW, ago, deployment, environment, project, service, snapshot } from "./fixtures";

const meta2 = { id: "s2", name: "vps-2", url: "https://vps-2", transport: "direct" as const, serves: true, canDeploy: true };

/** shop in production on vps-1 and in staging on vps-2: the same project, two servers. */
const shop = () => {
  const prod = snapshot({ projects: [project({ source: { repo: "acme/shop", hosts: [] } })] });
  const staging = snapshot({
    server: meta2,
    projects: [project({ environments: [environment({ name: "staging" })], services: [service({ env: "staging", version: "v3", state: "degraded" })] })],
  });
  return groupProjects([staging, prod]);
};

describe("grouping the projects of every server", () => {
  it("joins the same project name over servers, and orders environments production, staging, others, previews", () => {
    const [p] = shop();
    expect(p.name).toBe("shop");
    expect(p.repo).toBe("acme/shop");
    expect(p.placements.map((x) => x.server.name)).toEqual(["vps-2", "vps-1"]);
    expect(p.environments.map((e) => [e.env.name, e.server.name])).toEqual([
      ["production", "vps-1"],
      ["staging", "vps-2"],
    ]);
  });

  it("takes the state of an environment from its services, and the project's from its worst enabled environment", () => {
    const [p] = shop();
    expect(p.environments.map((e) => e.state)).toEqual(["live", "degraded"]);
    expect(p.state).toBe("degraded");
  });

  it("keeps the copy of an environment that runs elsewhere out of a project several servers hold, and counts one file's issues once", () => {
    const issue: Issue = { path: "landing/web.run.health", message: "no health check", severity: "warning" };
    const file = (env: string, runsOn: string) => ({ hash: "same-file", issues: [issue], environments: [environment({ name: "eu", server: "vps-1" }), environment({ name: "us", server: "vps-2", state: "unknown" as const })].map((e) => (e.name === env ? { ...e, state: "live" as const } : { ...e, state: "unknown" as const })), services: [service({ env, version: runsOn })] });
    const eu = snapshot({ projects: [project({ name: "landing", ...file("eu", "v-eu") })] });
    const us = snapshot({ server: meta2, projects: [project({ name: "landing", ...file("us", "v-us") })] });
    const [p] = groupProjects([eu, us]);
    expect(p.environments.map((e) => [e.env.name, e.server.name, e.state])).toEqual([
      ["eu", "vps-1", "live"],
      ["us", "vps-2", "live"],
    ]);
    expect(p.state).toBe("live");
    expect(p.issues).toBe(1);
  });

  it("keeps the copy that says it runs elsewhere when the server it names does not list the environment: it is all that is known", () => {
    const only = snapshot({ projects: [project({ name: "landing", environments: [environment({ name: "eu" }), environment({ name: "us", server: "vps-2", state: "unknown" })], services: [service({ env: "eu" })] })] });
    const other = snapshot({ server: meta2, projects: [project({ name: "landing", environments: [environment({ name: "eu", server: "vps-1", state: "unknown" })], services: [] })] });
    const [p] = groupProjects([only, other]);
    expect(p.environments.map((e) => [e.env.name, e.server.name])).toEqual([
      ["eu", "vps-1"],
      ["us", "vps-1"],
    ]);
  });

  it("leaves a disabled environment out of the project's state, and falls back on the environment's own state when it has no services", () => {
    const snap = snapshot({
      projects: [
        project({
          environments: [environment({ name: "production", state: "live" }), environment({ name: "staging", enabled: false, state: "down", services: [] }), environment({ name: "qa", state: "blocked", services: [] })],
          services: [service()],
        }),
      ],
    });
    const [p] = groupProjects([snap]);
    expect(p.environments.map((e) => [e.env.name, e.state])).toEqual([
      ["production", "live"],
      ["staging", "down"],
      ["qa", "blocked"],
    ]);
    expect(p.state).toBe("blocked");
  });

  it("counts the stale services and the issues of the project's files", () => {
    const stale = service({ service: "w", state: "stale", stale: [{ kind: "secret", name: "K", changed_at: ago(HOUR) }] });
    const [p] = groupProjects([snapshot({ projects: [project({ services: [service(), stale], issues: [{ severity: "warning", path: "a", message: "m" }] })] })]);
    expect([p.stale, p.issues]).toEqual([1, 1]);
  });

  it("lists previews after the declared environments, soonest expiry first across projects", () => {
    const preview = (name: string, expires?: string) => environment({ name, kind: "instance", services: [], expires_at: expires });
    const snap = snapshot({ projects: [project({ name: "a", environments: [preview("pr-2", ago(-2 * HOUR)), environment(), preview("pr-1", ago(-HOUR))], services: [] }), project({ name: "b", environments: [preview("pr-9")], services: [] })] });
    const projects = groupProjects([snap]);
    expect(projects[0].environments.map((e) => e.env.name)).toEqual(["production", "pr-1", "pr-2"]);
    expect(previewsOf(projects).map((p) => `${p.project}/${p.env.env.name}`)).toEqual(["a/pr-1", "a/pr-2", "b/pr-9"]);
  });

  it("sorts projects by name and has none for a fleet without projects", () => {
    expect(groupProjects([snapshot({ projects: [project({ name: "zed" }), project({ name: "alpha" })] })]).map((p) => p.name)).toEqual(["alpha", "zed"]);
    expect(groupProjects([snapshot({ projects: [] })])).toEqual([]);
  });

  it("opens a project with one service on that service", () => {
    expect(soleService(groupProjects([snapshot()])[0])?.service).toBe("web");
    const two = groupProjects([snapshot({ projects: [project({ services: [service(), service({ service: "worker" })] })] })])[0];
    expect(soleService(two)).toBeNull();
    expect(projectServices(two)).toHaveLength(2);
  });
});

describe("the worst state", () => {
  it("ranks down above degraded above blocked above stale, and says unknown for nothing", () => {
    expect(worstState(["live", "stale", "blocked"])).toBe("blocked");
    expect(worstState(["live", "down", "degraded"])).toBe("down");
    expect(worstState(["stopped", "live"])).toBe("live");
    expect(worstState([])).toBe("unknown");
  });
});

describe("what an environment says", () => {
  const env = (state: "live" | "down", last = deployment()) => groupProjects([snapshot({ projects: [project({ environments: [environment({ state })], services: [service({ state, last_deployment: last })] })] })])[0].environments[0];

  it("is the agent's state in one word", () => {
    expect(environmentState(env("live"), NOW)).toMatchObject({ tone: "success", label: "Live", state: "live" });
    expect(environmentState(env("down"), NOW)).toMatchObject({ tone: "danger", label: "Down" });
  });

  it("keeps Live but warns when the last deployment failed recently, and not for a failure from long ago", () => {
    expect(environmentState(env("live", deployment({ status: "failed", finished_at: ago(HOUR) })), NOW)).toMatchObject({ tone: "warning", label: "Live", warning: "last deployment failed" });
    expect(environmentState(env("live", deployment({ status: "rolled_back", finished_at: ago(HOUR) })), NOW).warning).toBe("last deployment was rolled back");
    expect(environmentState(env("live", deployment({ status: "failed", finished_at: ago(14 * 24 * HOUR) })), NOW)).toMatchObject({ tone: "success", label: "Live" });
  });
});

describe("serving versions and jobs", () => {
  it("names one version, or each service's when they differ, or nothing", () => {
    const env = (services: ReturnType<typeof service>[]) => groupProjects([snapshot({ projects: [project({ services })] })])[0].environments[0];
    expect(servingVersion(env([service(), service({ service: "w" })]))).toBe("v2");
    expect(servingVersion(env([service(), service({ service: "w", version: "v1" })]))).toBe("web v2, w v1");
    expect(servingVersion(env([service({ version: undefined })]))).toBeNull();
  });

  it("finds the next scheduled run among unpaused jobs", () => {
    const job = (name: string, next: string, paused = false) => service({ service: name, kind: "job", job: { action: "run", paused, next_run: next } });
    expect(nextJob([job("a", "2026-11-21T00:00:00Z"), job("b", "2026-11-20T18:00:00Z"), job("c", "2026-11-20T01:00:00Z", true)])).toEqual({ service: "b", at: "2026-11-20T18:00:00Z" });
    expect(nextJob([service()])).toBeNull();
  });
});

describe("which version is where", () => {
  it("lays out project × environment and flags where production and staging have drifted", () => {
    const m = versionMatrix(shop());
    expect(m.envs).toEqual(["production", "staging"]);
    expect(m.rows).toEqual([
      expect.objectContaining({ project: "shop", service: "web", differs: true, cells: { production: expect.objectContaining({ version: "v2" }), staging: expect.objectContaining({ version: "v3", state: "degraded" }) } }),
    ]);
  });

  it("does not flag environments that run the same version, and leaves previews out of the columns", () => {
    const snap = snapshot({
      projects: [project({ environments: [environment(), environment({ name: "staging" }), environment({ name: "pr-1", kind: "instance" })], services: [service(), service({ env: "staging" }), service({ env: "pr-1", version: "v9" })] })],
    });
    const m = versionMatrix(groupProjects([snap]));
    expect(m.envs).toEqual(["production", "staging"]);
    expect(m.rows[0].differs).toBe(false);
  });
});

describe("planning a promotion", () => {
  const [p] = shop();
  const [prod, staging] = p.environments;

  it("lists what differs, from the source's version to the target's", () => {
    expect(planPromotion(staging, prod)).toEqual({ ok: true, services: [{ service: "web", from: "v3", to: "v2" }] });
  });

  it("refuses itself, a template, an environment with nothing serving and one already identical", () => {
    expect(planPromotion(prod, prod)).toMatchObject({ ok: false, reason: "An environment cannot be promoted to itself." });
    expect(planPromotion({ ...prod, env: { ...prod.env, kind: "template" } }, staging)).toMatchObject({ ok: false });
    expect(planPromotion({ ...prod, services: [] }, staging)).toMatchObject({ ok: false, reason: "Nothing serves in production yet." });
    expect(planPromotion(prod, { ...prod, server: staging.server, env: { ...prod.env, name: "copy" }, services: prod.services })).toMatchObject({ ok: false, reason: "copy already runs what production runs." });
  });
});

describe("countServices", () => {
  it("tells the jobs apart from what stays up", () => {
    const of = (...kinds: ("container" | "job")[]) => countServices(kinds.map((kind) => ({ kind })));
    expect([of(), of("container"), of("container", "container", "job"), of("job", "job")]).toEqual(["0 services", "1 service", "2 services, 1 job", "2 jobs"]);
  });
});
