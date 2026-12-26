import { Agent } from "undici";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { githubPublicArchive } from "@/lib/source-archive-core";
import type { ServicePlan } from "@/contract/types";
import { AgentClient } from "@/lib/agent";
import type { OpsContext } from "@/lib/ops/context";
import { FakeAgent } from "./fake-agent";
import { environment, project, service } from "./fixtures";

const { head } = vi.hoisted(() => ({ head: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/repo-read", () => ({ headOf: head }));
const { deployNewServices } = await import("@/lib/ops/first-deploy");

const pool = new Agent();
const SHA = "d".repeat(40);
let fake: FakeAgent;
const ctx = (): OpsContext => ({ agent: new AgentClient(fake.connection(), pool, "dashboard"), server: { id: "s1", name: "fake-1" }, actor: "dashboard", scope: "config", audit: () => undefined, sourceFor: async (_ref: unknown, sha: string) => githubPublicArchive("acme/blog", sha) }) as unknown as OpsContext;
const plan = (over: Partial<ServicePlan> = {}): ServicePlan => ({ line: 1, steps: [], before_build: [], before_activate: [], after_activate: [], publish: [], image: "ghcr.io/example/app", ...over });
const fresh = (name: string, over: Parameters<typeof service>[0] = {}) => service({ project: "blog", service: name, version: undefined, state: "unknown" as never, last_deployment: undefined, plan: plan(), ...over });

beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(async () => {
  await pool.close();
  await fake.close();
});
beforeEach(() => {
  fake.requests.length = 0;
  fake.writes.length = 0;
  head.mockReset();
  head.mockResolvedValue({ sha: SHA, committedAt: "2026-01-02T03:04:05Z" });
  fake.state.projects = [
    project({
      name: "blog",
      environments: [environment({ name: "production", services: [] }), environment({ name: "staging", services: [] })],
      services: [
        fresh("web"),
        fresh("api", { plan: plan({ image: "ghcr.io/example/api" }) }),
        fresh("built", { plan: plan({ build: { dockerfile: "Dockerfile" } as never }) }),
        fresh("serving", { version: "v1", state: "live" }),
        fresh("off", { enabled: false }),
        fresh("db", { kind: "database" }),
        fresh("web", { env: "staging" }),
      ],
    }),
  ];
});

const deployed = () => fake.writes.filter((w) => w.method === "POST").map((w) => ({ path: decodeURIComponent(w.path), body: typeof w.body === "string" ? JSON.parse(w.body) : w.body }));

describe("the first deployment of a new project", () => {
  it("deploys what runs from an image and nothing has deployed, in production only, each by what its file names", async () => {
    expect(await deployNewServices(ctx(), "blog")).toBe(2);
    expect(deployed().map((d) => d.path).sort()).toEqual(["/v2/services/blog/api@production/deployments", "/v2/services/blog/web@production/deployments"]);
    for (const { body } of deployed()) {
      expect(body).toMatchObject({ trigger: "manual" });
      expect(body.version ?? body.tag ?? body.sha).toBeUndefined();
    }
  });

  it("deploys the newest commit of the branch for what is made from the repository, read once", async () => {
    fake.state.projects[0].source = { repo: "acme/blog", branch: "main", hosts: [] };
    fake.state.projects[0].services.push(
      fresh("nightly", { kind: "job", plan: plan({ image: undefined, build: { preset: "python" } as never }) }),
      fresh("cleanup", { kind: "job", plan: plan({ image: undefined }) }),
      fresh("released", { plan: plan({ build: { dockerfile: "Dockerfile" } as never }), triggers: { manual: false, push: false, push_branches: [], push_paths: [], tag: "v*", pull_request: false } }),
    );
    expect(await deployNewServices(ctx(), "blog")).toBe(4);
    const built = deployed().filter((d) => d.body.sha !== undefined);
    expect(built.map((d) => d.path).sort()).toEqual(["/v2/services/blog/built@production/deployments", "/v2/services/blog/nightly@production/deployments"]);
    for (const { body } of built) expect(body).toMatchObject({ sha: SHA, trigger: "manual" });
    expect(head).toHaveBeenCalledTimes(1);
    expect(head).toHaveBeenCalledWith("acme/blog", "main");
  });

  it("still deploys the images when the repository cannot be read, and reads none for code that is not on GitHub", async () => {
    fake.state.projects[0].source = { repo: "acme/blog", branch: "main", hosts: [] };
    head.mockRejectedValue(new Error("unreachable"));
    expect(await deployNewServices(ctx(), "blog")).toBe(2);
    head.mockClear();
    fake.state.projects[0].source = { dir: "/srv/blog", hosts: [] } as never;
    await deployNewServices(ctx(), "blog");
    expect(head).not.toHaveBeenCalled();
  });

  it("leaves a service that serves, one switched off and a database that is only declared alone", async () => {
    await deployNewServices(ctx(), "blog");
    for (const name of ["serving", "off", "db"]) expect(deployed().some((d) => d.path.includes(`/blog/${name}@`))).toBe(false);
  });

  it("creates a managed database, before what uses it", async () => {
    fake.state.projects[0].services.push(fresh("shared", { kind: "database", plan: undefined, database: { engine: "mysql", managed: true, has_password: false } as never }));
    expect(await deployNewServices(ctx(), "blog")).toBe(3);
    expect(deployed()[0].path).toBe("/v2/services/blog/shared@production/deployments");
  });

  it("starts nothing, and fails nothing, for a project the agent does not have", async () => {
    expect(await deployNewServices(ctx(), "nope")).toBe(0);
    expect(fake.writes).toHaveLength(0);
  });
});
