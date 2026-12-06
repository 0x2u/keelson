import { Agent } from "undici";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServicePlan } from "@/contract/types";
import { AgentClient } from "@/lib/agent";
import type { OpsContext } from "@/lib/ops/context";
import { FakeAgent } from "./fake-agent";
import { environment, project, service } from "./fixtures";

vi.mock("server-only", () => ({}));
const { deployNewImages } = await import("@/lib/ops/first-deploy");

const pool = new Agent();
let fake: FakeAgent;
const ctx = (): OpsContext => ({ agent: new AgentClient(fake.connection(), pool, "dashboard"), server: { id: "s1", name: "fake-1" }, actor: "dashboard", scope: "config", audit: () => undefined }) as unknown as OpsContext;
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

describe("the first deployment of a new project", () => {
  it("deploys what runs from an image and nothing has deployed, in production only, each by what its file names", async () => {
    expect(await deployNewImages(ctx(), "blog")).toBe(2);
    const posted = fake.writes.filter((w) => w.method === "POST").map((w) => decodeURIComponent(w.path));
    expect(posted.sort()).toEqual(["/v2/services/blog/api@production/deployments", "/v2/services/blog/web@production/deployments"]);
    for (const w of fake.writes) {
      const body = typeof w.body === "string" ? JSON.parse(w.body) : w.body;
      expect(body).toMatchObject({ trigger: "manual" });
      expect(body.version ?? body.tag ?? body.sha).toBeUndefined();
    }
  });

  it("leaves a service that builds from a commit, one that serves, one switched off and a database alone", async () => {
    await deployNewImages(ctx(), "blog");
    const touched = fake.writes.map((w) => decodeURIComponent(w.path));
    for (const name of ["built", "serving", "off", "db"]) expect(touched.some((p) => p.includes(`/blog/${name}@`))).toBe(false);
  });

  it("starts nothing, and fails nothing, for a project the agent does not have", async () => {
    expect(await deployNewImages(ctx(), "nope")).toBe(0);
    expect(fake.writes).toHaveLength(0);
  });
});
