import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Agent } from "undici";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceView } from "@/contract/types";
import { AgentClient } from "@/lib/agent";
import { DEPLOY_BUSY_MS, BUILD_TIMEOUT_MS, isHandoff } from "@/lib/handoff-core";
import type { HandoffEnv, HandoffServer } from "@/lib/handoff";
import type { OpAuditEntry, OpsContext } from "@/lib/ops/context";
import { FakeAgent, type RecordedRequest } from "./fake-agent";
import { NOW, environment, info, meta, project, service, snapshot, system } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-handoff-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;

const { db } = await import("@/lib/db");
const { createHandoffs, getHandoff, handoffEvents, inFlightHandoffs, listHandoffs } = await import("@/lib/handoff");
const { deploy } = await import("@/lib/ops/deployments");
const { cancelHandoff } = await import("@/lib/ops/handoffs");

// The orchestration of a build handed to another server, against two real in-memory agents over HTTP (tests/fake-agent.ts): the
// serving server, whose service says `build_on: builder`, and the builder, whose copy of the service is build-only. Each test
// asserts what the serving agent was and was not asked to do: a build that fails must leave it alone.

const pool = new Agent();
let serving: FakeAgent;
let builder: FakeAgent;
let audits: OpAuditEntry[];
let announced: string[];
let clock: number;
let registry: HandoffServer[];
let snapshots: Record<string, ReturnType<typeof snapshot>>;

const SHA = "a".repeat(40);
const REF = { project: "shop", service: "web", env: "production" };
const IMAGE = `keelson-local/web:${SHA}`;
const SLOT = `shop/web@production ${IMAGE}`;

beforeAll(async () => {
  serving = await FakeAgent.start({ name: "serving" });
  builder = await FakeAgent.start({ name: "builder", token: "builder-read", deploySecret: "builder-secret" });
});
afterAll(async () => {
  await pool.close();
  await serving.close();
  await builder.close();
  rmSync(dir, { recursive: true, force: true });
});

function reset(fake: FakeAgent, over: Partial<ServiceView>): void {
  fake.requests.length = 0;
  fake.setDown(false);
  fake.autoFinish(true);
  fake.state.deployments = [];
  fake.state.artifacts.clear();
  fake.state.importRefusal = undefined;
  fake.state.exportChecksum = undefined;
  fake.state.exportWithoutChecksum = false;
  fake.state.exportDelayMs = 0;
  fake.state.deployRefusal = undefined;
  fake.state.projects = [project({ environments: [environment({ services: ["web"] })], services: [service({ service: "web", version: "v2", ...over })] })];
}

beforeEach(() => {
  db().exec("DELETE FROM handoffs");
  reset(serving, { build_on: "builder" });
  reset(builder, { build_only: true, version: undefined, state: "stopped" });
  audits = [];
  announced = [];
  clock = NOW;
  registry = [
    { id: "s1", name: "serving", canDeploy: true },
    { id: "b1", name: "builder", canDeploy: true },
  ];
  snapshots = {
    s1: snapshot({ server: meta({ id: "s1", name: "serving" }) }),
    b1: snapshot({ server: meta({ id: "b1", name: "builder" }), info: info({ name: "builder" }), system: system() }),
  };
});

const fakes: Record<string, FakeAgent> = {};
const env = (over: Partial<HandoffEnv> = {}): HandoffEnv => {
  fakes.s1 = serving;
  fakes.b1 = builder;
  return {
    servers: () => registry,
    snapshot: async (id) => snapshots[id],
    agent: (id, actor) => (fakes[id] ? new AgentClient(fakes[id].connection(), pool, actor) : undefined),
    sourceFor: () => async (ref, sha) => ({ url: `https://api.github.com/repos/acme/${ref.project}/tarball/${sha}`, token: "ghs_x" }),
    audit: (e) => audits.push(e),
    announce: (id) => announced.push(id),
    now: () => clock,
    ...over,
  };
};

const ctxOf = (handoffs: ReturnType<typeof createHandoffs> | null, over: Partial<OpsContext> = {}): OpsContext => ({
  agent: new AgentClient(serving.connection(), pool),
  server: { id: "s1", name: "serving" },
  actor: "token:ci",
  scope: "deploy",
  audit: (e) => audits.push(e),
  ...(handoffs ? { handoff: handoffs.host } : {}),
  ...over,
});

const writes = (fake: FakeAgent, suffix: string): RecordedRequest[] => fake.writes.filter((r) => r.path.endsWith(suffix));
const startedBuilds = () => writes(builder, "/deployments").filter((r) => r.method === "POST");
const servingDeploys = () => writes(serving, "/deployments").filter((r) => r.method === "POST");
const bodyOf = (r: RecordedRequest) => JSON.parse(r.body) as Record<string, unknown>;

async function begin(h = createHandoffs(env()), over: { idempotencyKey?: string } = {}) {
  const result = await deploy(ctxOf(h), { ref: REF, sha: SHA, branch: "main", trigger: "push", committedAt: "2026-11-20T10:00:00Z", ...over });
  if (!result.ok || !isHandoff(result.value)) throw new Error(`not a handoff: ${JSON.stringify(result)}`);
  return { h, handoff: result.value };
}

describe("a commit of a service that builds on another server", () => {
  it("is built on the builder, moved to the serving server and deployed there, and answers at once with the handoff", async () => {
    const h = createHandoffs(env());
    const { handoff } = await begin(h);

    expect(handoff).toMatchObject({ kind: "handoff", status: "building", ref: "shop/web@production", sha: SHA, branch: "main", serving: { id: "s1", name: "serving" }, builder: { id: "b1", name: "builder", deployment_id: builder.state.deployments[0].id } });
    // The builder got the commit and where to download it, the way a server that builds for itself would; the serving server nothing.
    expect(startedBuilds()).toHaveLength(1);
    expect(bodyOf(startedBuilds()[0])).toEqual({ sha: SHA, branch: "main", source: { url: `https://api.github.com/repos/acme/shop/tarball/${SHA}`, token: "ghs_x" }, trigger: "push", committed_at: "2026-11-20T10:00:00Z" });
    expect(serving.writes).toEqual([]);
    expect(audits).toEqual([{ event: "handoff_start", detail: expect.stringContaining(`serving: shop/web@production building on builder (${handoff.id})`), actor: "token:ci" }]);

    await h.tick();

    const row = getHandoff(handoff.id);
    expect(row).toMatchObject({ status: "done", version: IMAGE, servingDeploymentId: serving.state.deployments[0].id, error: null });
    // The image crossed with its checksum, then the serving agent was asked for that image, with the request's context.
    const imported = writes(serving, "/artifacts/import");
    expect(imported).toHaveLength(1);
    const query = new URL(imported[0].uri, "http://x").searchParams;
    expect(Object.fromEntries(query)).toEqual({ project: "shop", service: "web", env: "production", version: IMAGE, kind: "image", sha256: createHash("sha256").update(`image of ${IMAGE}`).digest("hex") });
    expect(bodyOf(writes(builder, "/artifacts/export")[0])).toEqual({ project: "shop", service: "web", env: "production", version: IMAGE, kind: "image" });
    expect(servingDeploys()).toHaveLength(1);
    expect(bodyOf(servingDeploys()[0])).toEqual({ version: IMAGE, branch: "main", trigger: "push", committed_at: "2026-11-20T10:00:00Z" });
    expect(serving.state.artifacts.has(SLOT)).toBe(true);
    expect(audits.map((e) => e.event)).toEqual(["handoff_start", "handoff_done"]);
    expect(announced).toContain("s1");
    // What the dashboard did is written down, phase by phase, for the page of the pipeline.
    expect(handoffEvents(handoff.id).map((e) => [e.phase, e.level, e.message])).toEqual([
      ["build", "info", expect.stringMatching(/^Asked builder to build a{7} of main: deployment \S+ there\. serving deploys the image/)],
      ["build", "info", `builder built ${IMAGE}.`],
      ["transfer", "info", `Asking builder for ${IMAGE}.`],
      ["transfer", "info", expect.stringMatching(/^builder sends \S+ \S+, SHA-256 [0-9a-f]{64}; it goes through this dashboard to serving\.$/)],
      ["transfer", "info", expect.stringMatching(/^serving received \S+ B, .*\/s; the SHA-256 matched and the image is loaded\.$/)],
      ["deploy", "info", `serving started deployment ${serving.state.deployments[0].id} of ${IMAGE}.`],
    ]);
  });

  it("waits for the build, leaving the serving server alone, and goes on when the build ends", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();

    await h.tick();
    expect(getHandoff(handoff.id)?.status).toBe("building");
    expect(serving.writes).toEqual([]);

    builder.settle(handoff.builder.deployment_id as string, "succeeded");
    await h.tick();
    expect(getHandoff(handoff.id)).toMatchObject({ status: "done", version: IMAGE });
    expect(servingDeploys()).toHaveLength(1);
  });

  it("moves an image of several megabytes intact", async () => {
    const { h, handoff } = await begin();
    const image = randomBytes(3_000_000);
    builder.state.artifacts.set(SLOT, { data: image });

    await h.tick();

    expect(getHandoff(handoff.id)?.status).toBe("done");
    expect(serving.state.artifacts.get(SLOT)?.data.equals(image)).toBe(true);
  });

  it("is not a handoff when it is not a commit, or when the service builds where it runs", async () => {
    const h = createHandoffs(env());
    const version = await deploy(ctxOf(h), { ref: REF, version: "v3" });
    expect(version.ok && !isHandoff(version.value) && version.value.version).toBe("v3");
    expect(servingDeploys()).toHaveLength(1);
    expect(builder.requests).toEqual([]);

    serving.state.projects[0].services[0].build_on = undefined;
    const commit = await deploy(ctxOf(h), { ref: REF, sha: SHA });
    expect(commit.ok && !isHandoff(commit.value)).toBe(true);
    expect(bodyOf(servingDeploys()[1])).toMatchObject({ sha: SHA });
    expect(listHandoffs(10)).toEqual([]);
    expect(builder.requests).toEqual([]);
  });

  it("is refused, nothing done, by a caller that cannot hand a build over", async () => {
    const result = await deploy(ctxOf(null), { ref: REF, sha: SHA });
    expect(result).toMatchObject({ ok: false, error: { code: "conflict", status: 409 } });
    expect(!result.ok && result.error.message).toContain("serving is untouched");
    expect(serving.writes).toEqual([]);
    expect(builder.requests).toEqual([]);
  });
});

describe("a builder that cannot build is refused before anything is asked of it", () => {
  const refused = async (why: RegExp, code = "conflict") => {
    const result = await deploy(ctxOf(createHandoffs(env())), { ref: REF, sha: SHA });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(code);
    expect(result.error.message).toMatch(why);
    expect(result.error.message).toContain("serving is untouched: it still serves what it served before.");
    // The serving agent was only read; the builder was not called at all; no handoff exists.
    expect(serving.writes).toEqual([]);
    expect(builder.requests).toEqual([]);
    expect(listHandoffs(10)).toEqual([]);
    expect(audits.at(-1)?.event).toBe("deployment_deploy_failed");
  };

  it("when no server has the name", async () => {
    registry = registry.filter((s) => s.id !== "b1");
    await refused(/no server named builder is registered/);
  });

  it("when it is read-only", async () => {
    snapshots.b1 = snapshot({ server: meta({ id: "b1", name: "builder" }), info: info({ read_only: true }) });
    await refused(/read-only/);
  });

  it("when this dashboard has no deploy secret for it", async () => {
    registry = registry.map((s) => (s.id === "b1" ? { ...s, canDeploy: false } : s));
    await refused(/no deploy secret/);
  });

  it("when its agent does not answer, which may pass", async () => {
    snapshots.b1 = snapshot({ server: meta({ id: "b1", name: "builder" }), reach: "down", error: "connection refused" });
    await refused(/does not answer \(connection refused\)/, "unavailable");
  });

  it("when it is the server that runs the service", async () => {
    serving.state.projects[0].services[0].build_on = "serving";
    await refused(/build\.on must name another server/);
  });

  it("when the builder's own agent refuses the build, with its reason", async () => {
    builder.state.deployRefusal = { code: "busy", message: "the build queue is full" };
    const result = await deploy(ctxOf(createHandoffs(env())), { ref: REF, sha: SHA });
    expect(result).toMatchObject({ ok: false, error: { code: "busy" } });
    expect(!result.ok && result.error.message).toBe("The build could not start on builder: the build queue is full. serving is untouched: it still serves what it served before.");
    expect(serving.writes).toEqual([]);
    expect(listHandoffs(10)).toEqual([]);
  });

  it("when its copy of the project's file differs from the serving server's, before any build", async () => {
    const same = builder.state.configs.projects.shop;
    builder.state.configs.projects.shop = { content: `${same.content}\n# an older recipe\n`, version: same.version + 1 };
    try {
      const result = await deploy(ctxOf(createHandoffs(env())), { ref: REF, sha: SHA });
      expect(result).toMatchObject({ ok: false, error: { code: "conflict", status: 409 } });
      expect(!result.ok && result.error.message).toBe(
        "The file of shop on builder differs from the one on serving, and builder builds from its own. Make the two the same (Configuration on each), then deploy again. serving is untouched: it still serves what it served before.",
      );
      expect(startedBuilds()).toEqual([]);
      expect(serving.writes).toEqual([]);
      expect(listHandoffs(10)).toEqual([]);
    } finally {
      builder.state.configs.projects.shop = same;
    }
  });
});

describe("a handoff already running for the service", () => {
  const second = async (h: ReturnType<typeof createHandoffs>, sha: string) => {
    const result = await deploy(ctxOf(h), { ref: REF, sha, trigger: "push" });
    if (!result.ok || !isHandoff(result.value)) throw new Error(`not a handoff: ${JSON.stringify(result)}`);
    return result.value;
  };

  it("lets the next commit wait for its turn, then builds and deploys it", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    const next = await second(h, "b".repeat(40));
    expect(next).toMatchObject({ status: "waiting", sha: "b".repeat(40) });
    expect(startedBuilds()).toHaveLength(1);
    await h.tick();
    expect(getHandoff(next.id)?.status).toBe("waiting");

    builder.autoFinish(true);
    builder.settle(builder.state.deployments[0].id, "succeeded");
    for (let i = 0; i < 3; i++) await h.tick();
    expect(getHandoff(handoff.id)?.status).toBe("done");
    expect(getHandoff(next.id)?.status).toBe("done");
    expect(startedBuilds().map((r) => bodyOf(r).sha)).toEqual([SHA, "b".repeat(40)]);
    expect(servingDeploys().map((r) => bodyOf(r).version)).toEqual([IMAGE, `keelson-local/web:${"b".repeat(40)}`]);
  });

  it("builds only the newest of the ones that came in meanwhile, and says what became of the others", async () => {
    builder.autoFinish(false);
    const { h } = await begin();
    const passed = await second(h, "b".repeat(40));
    const newest = await second(h, "c".repeat(40));
    expect(getHandoff(passed.id)).toMatchObject({ status: "cancelled", error: expect.stringContaining("ccccccc came in before its turn") });
    expect(getHandoff(newest.id)?.status).toBe("waiting");
    expect(listHandoffs(10).filter((r) => r.status === "waiting")).toHaveLength(1);
  });

  it("is one handoff for the same commit, whether it is being built or waits", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    expect((await second(h, SHA)).id).toBe(handoff.id);
    const next = await second(h, "b".repeat(40));
    expect((await second(h, "b".repeat(40))).id).toBe(next.id);
    expect(startedBuilds()).toHaveLength(1);
  });

  it("goes on with the one that waits when the one before it fails", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    const next = await second(h, "b".repeat(40));
    builder.settle(builder.state.deployments[0].id, "failed", "exit code 1");
    await h.tick();
    await h.tick();
    expect(getHandoff(handoff.id)?.status).toBe("failed");
    expect(getHandoff(next.id)?.status).toBe("building");
    expect(startedBuilds()).toHaveLength(2);
  });

  it("can be cancelled while it waits: nothing was asked of the builder for it", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    const next = await second(h, "b".repeat(40));
    expect((await cancelHandoff(ctxOf(h), { id: next.id })).ok).toBe(true);
    expect(getHandoff(next.id)?.status).toBe("cancelled");
    expect(getHandoff(handoff.id)?.status).toBe("building");
    expect(writes(builder, "/cancel")).toEqual([]);
  });

  it("still takes its turn in a dashboard that restarted meanwhile", async () => {
    builder.autoFinish(false);
    const { h } = await begin();
    const next = await second(h, "b".repeat(40));
    builder.autoFinish(true);
    builder.settle(builder.state.deployments[0].id, "succeeded");
    const after = createHandoffs(env());
    for (let i = 0; i < 3; i++) await after.tick();
    expect(getHandoff(next.id)?.status).toBe("done");
    expect(startedBuilds()).toHaveLength(2);
  });

  it("answers a repeat of the same request, by its idempotency key, with the same handoff", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin(createHandoffs(env()), { idempotencyKey: "retry-1" });
    const again = await deploy(ctxOf(h), { ref: REF, sha: SHA, idempotencyKey: "retry-1" });
    expect(again.ok && isHandoff(again.value) && again.value.id).toBe(handoff.id);
    expect(startedBuilds()).toHaveLength(1);
  });

  it("lets the next one start once it is over", async () => {
    const { h, handoff } = await begin();
    await h.tick();
    expect(getHandoff(handoff.id)?.status).toBe("done");
    const next = await deploy(ctxOf(h), { ref: REF, sha: "b".repeat(40) });
    expect(next.ok && isHandoff(next.value)).toBe(true);
  });
});

describe("a build that does not succeed", () => {
  it("fails the handoff with the builder's error and what still serves, and never asks the serving server to import or deploy", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    builder.settle(handoff.builder.deployment_id as string, "failed", "npm run build exited 1");

    await h.tick();

    const row = getHandoff(handoff.id);
    expect(row?.status).toBe("failed");
    expect(row?.error).toBe("The build failed on builder: npm run build exited 1. serving still serves v2 for web in production.");
    expect(serving.writes).toEqual([]);
    expect(writes(builder, "/artifacts/export")).toEqual([]);
    expect(audits.at(-1)).toMatchObject({ event: "handoff_failed", actor: "token:ci", detail: expect.stringContaining("npm run build exited 1") });
    expect(inFlightHandoffs()).toEqual([]);
  });

  it("fails one the builder cancelled", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    builder.settle(handoff.builder.deployment_id as string, "cancelled");
    await h.tick();
    expect(getHandoff(handoff.id)).toMatchObject({ status: "failed", error: expect.stringContaining("The build on builder was cancelled") });
    expect(serving.writes).toEqual([]);
  });

  it("fails one the builder no longer knows", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    builder.state.deployments = [];
    await h.tick();
    expect(getHandoff(handoff.id)).toMatchObject({ status: "failed", error: expect.stringContaining("Could not read the build on builder") });
  });

  it("keeps waiting while the builder does not answer, and gives up at the build's time limit, stopping the build", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    builder.setDown(true);
    await h.tick();
    expect(getHandoff(handoff.id)?.status).toBe("building");

    builder.setDown(false);
    clock += BUILD_TIMEOUT_MS + 1;
    await h.tick();
    expect(getHandoff(handoff.id)).toMatchObject({ status: "failed", error: expect.stringContaining("did not finish within 2 hours") });
    expect(builder.state.deployments[0].status).toBe("cancelled");
    expect(serving.writes).toEqual([]);
  });
});

describe("an image that does not cross", () => {
  it("is not trusted when its checksum does not match: nothing is deployed", async () => {
    const { h, handoff } = await begin();
    builder.state.exportChecksum = "f".repeat(64);

    await h.tick();

    expect(getHandoff(handoff.id)).toMatchObject({ status: "failed", error: expect.stringMatching(/serving did not take the image: the archive does not hash to the sha256 given\. serving still serves v2/) });
    expect(serving.state.artifacts.size).toBe(0);
    expect(servingDeploys()).toEqual([]);
    expect(handoffEvents(handoff.id).at(-1)).toMatchObject({ phase: "transfer", level: "error", message: expect.stringContaining("serving did not take the image") });
  });

  it("is not sent at all when the builder gives no checksum", async () => {
    const { h, handoff } = await begin();
    builder.state.exportWithoutChecksum = true;
    await h.tick();
    expect(getHandoff(handoff.id)).toMatchObject({ status: "failed", error: expect.stringContaining("without its checksum") });
    expect(writes(serving, "/artifacts/import")).toEqual([]);
    expect(servingDeploys()).toEqual([]);
  });

  it("fails with the serving server's reason when it refuses the import", async () => {
    const { h, handoff } = await begin();
    serving.state.importRefusal = "no space left on the device";
    await h.tick();
    expect(getHandoff(handoff.id)).toMatchObject({ status: "failed", error: expect.stringContaining("serving did not take the image: no space left on the device") });
    expect(servingDeploys()).toEqual([]);
  });

  it("fails when the builder cannot give the image", async () => {
    const { h, handoff } = await begin();
    builder.state.artifacts.clear();
    await h.tick();
    expect(getHandoff(handoff.id)).toMatchObject({ status: "failed", error: expect.stringContaining("builder could not give the image: no such version") });
    expect(writes(serving, "/artifacts/import")).toEqual([]);
  });
});

describe("a serving server that does not accept the deployment", () => {
  it("fails the handoff and says the image is on it, still undeployed", async () => {
    const { h, handoff } = await begin();
    serving.state.deployRefusal = { code: "conflict", message: "the environment is frozen" };

    await h.tick();

    const row = getHandoff(handoff.id);
    expect(row).toMatchObject({ status: "failed", servingDeploymentId: null });
    expect(row?.error).toContain(`serving did not accept the deployment of the image (${IMAGE}, which is now on it): the environment is frozen`);
    expect(serving.state.artifacts.has(SLOT)).toBe(true);
  });

  it("waits while the service is busy, deploys when it is free, and gives up after a while", async () => {
    const { h, handoff } = await begin();
    serving.state.deployRefusal = { code: "busy", message: "another deployment of this service is running" };
    await h.tick();
    await h.tick();
    expect(getHandoff(handoff.id)?.status).toBe("deploying");
    // The wait is seen at every pass and written once.
    expect(handoffEvents(handoff.id).filter((e) => e.phase === "deploy")).toEqual([expect.objectContaining({ level: "warn", message: "serving is running another deployment of shop/web@production: the image waits on it and the deployment is asked again in a moment." })]);

    serving.state.deployRefusal = undefined;
    await h.tick();
    expect(getHandoff(handoff.id)).toMatchObject({ status: "done", servingDeploymentId: serving.state.deployments[0].id });

    // And one that stays busy is not waited for for ever.
    const second = await begin(h);
    serving.state.deployRefusal = { code: "busy", message: "another deployment of this service is running" };
    await h.tick();
    expect(getHandoff(second.handoff.id)?.status).toBe("deploying");
    clock += DEPLOY_BUSY_MS + 1;
    await h.tick();
    expect(getHandoff(second.handoff.id)).toMatchObject({ status: "failed", error: expect.stringContaining("another deployment of this service is running") });
  });
});

describe("a dashboard that restarts in the middle of a handoff", () => {
  const sql = (statement: string, ...args: (string | number | null)[]) => db().prepare(statement).run(...args);

  it("completes one left while building, by reading the build it started and not starting another", async () => {
    builder.autoFinish(false);
    const { handoff } = await begin(createHandoffs(env()));
    builder.settle(handoff.builder.deployment_id as string, "succeeded");

    await createHandoffs(env()).tick();

    expect(getHandoff(handoff.id)?.status).toBe("done");
    expect(startedBuilds()).toHaveLength(1);
    expect(servingDeploys()).toHaveLength(1);
  });

  it("completes one left while transferring, importing the image once", async () => {
    const { handoff } = await begin(createHandoffs(env()));
    sql("UPDATE handoffs SET status = 'transferring', version = ? WHERE id = ?", IMAGE, handoff.id);

    await createHandoffs(env()).tick();

    expect(getHandoff(handoff.id)).toMatchObject({ status: "done", version: IMAGE });
    expect(writes(serving, "/artifacts/import")).toHaveLength(1);
    expect(servingDeploys()).toHaveLength(1);
    expect(startedBuilds()).toHaveLength(1);
  });

  it("runs the transfer again when it was cut, whatever the serving server had received, and then deploys", async () => {
    const { handoff } = await begin(createHandoffs(env()));
    await createHandoffs(env()).tick();
    sql("UPDATE handoffs SET status = 'transferring', serving_deployment_id = NULL WHERE id = ?", handoff.id);
    serving.state.deployments = [];

    await createHandoffs(env()).tick();

    const imports = writes(serving, "/artifacts/import");
    expect(imports).toHaveLength(2);
    expect(getHandoff(handoff.id)?.status).toBe("done");
  });

  it("never deploys twice: a row that already names the serving deployment is closed without asking the agent", async () => {
    const { handoff } = await begin(createHandoffs(env()));
    sql("UPDATE handoffs SET status = 'deploying', version = ?, serving_deployment_id = 'd-already' WHERE id = ?", IMAGE, handoff.id);

    await createHandoffs(env()).tick();

    expect(getHandoff(handoff.id)).toMatchObject({ status: "done", servingDeploymentId: "d-already" });
    expect(serving.writes).toEqual([]);
  });

  it("never deploys twice: an answer that was lost comes back as the same deployment, by the idempotency key", async () => {
    const { handoff } = await begin(createHandoffs(env()));
    await createHandoffs(env()).tick();
    const first = getHandoff(handoff.id)?.servingDeploymentId;
    expect(first).toBeTruthy();
    // The process died after the agent answered and before the row was written.
    sql("UPDATE handoffs SET status = 'deploying', serving_deployment_id = NULL WHERE id = ?", handoff.id);

    await createHandoffs(env()).tick();

    expect(getHandoff(handoff.id)).toMatchObject({ status: "done", servingDeploymentId: first });
    expect(serving.state.deployments).toHaveLength(1);
  });

  it("does not start over a handoff that finished", async () => {
    const { h, handoff } = await begin();
    await h.tick();
    serving.requests.length = 0;
    builder.requests.length = 0;
    await h.tick();
    expect(serving.requests).toEqual([]);
    expect(builder.requests).toEqual([]);
    expect(getHandoff(handoff.id)?.status).toBe("done");
  });
});

describe("the worker", () => {
  it("never throws out of a pass: a handoff that cannot be advanced stays where it was", async () => {
    builder.autoFinish(false);
    const { handoff } = await begin(createHandoffs(env()));
    const failing = createHandoffs(env({ agent: () => ({ get: () => Promise.reject(new TypeError("boom")) }) as never }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(failing.tick()).resolves.toBeUndefined();
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
    expect(getHandoff(handoff.id)?.status).toBe("building");
  });

  it("does not advance a handoff that another pass is already advancing", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    builder.settle(handoff.builder.deployment_id as string, "succeeded");
    await Promise.all([h.tick(), h.tick()]);
    expect(servingDeploys()).toHaveLength(1);
    expect(writes(serving, "/artifacts/import")).toHaveLength(1);
  });
});

describe("cancelling a handoff", () => {
  it("stops the build on the builder and leaves the serving server alone, and a later pass does not move it", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();

    const result = await cancelHandoff(ctxOf(h), { id: handoff.id });

    expect(result).toMatchObject({ ok: true, value: { status: "cancelled" } });
    expect(builder.state.deployments[0].status).toBe("cancelled");
    expect(getHandoff(handoff.id)?.status).toBe("cancelled");
    expect(audits.at(-1)).toMatchObject({ event: "handoff_cancel", detail: `serving: handoff ${handoff.id}` });

    await h.tick();
    expect(getHandoff(handoff.id)?.status).toBe("cancelled");
    expect(serving.writes).toEqual([]);
    // The slot is free again.
    expect((await deploy(ctxOf(h), { ref: REF, sha: SHA })).ok).toBe(true);
  });

  it("stops a transfer that is going and does not deploy what it carried", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    builder.settle(handoff.builder.deployment_id as string, "succeeded");
    // The builder takes its time to begin giving the image: the cancel lands in the middle of the transfer.
    builder.state.exportDelayMs = 400;
    const pass = h.tick();
    await vi.waitFor(() => expect(getHandoff(handoff.id)?.status).toBe("transferring"));

    const result = await cancelHandoff(ctxOf(h), { id: handoff.id });
    await pass;

    expect(result).toMatchObject({ ok: true, value: { status: "cancelled" } });
    expect(getHandoff(handoff.id)?.status).toBe("cancelled");
    expect(writes(serving, "/artifacts/import")).toEqual([]);
    expect(servingDeploys()).toEqual([]);
    // The build is over: the builder was not asked to cancel it.
    expect(writes(builder, "/cancel")).toEqual([]);
  });

  it("says when the build on the builder could not be stopped", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    builder.setDown(true);
    const result = await cancelHandoff(ctxOf(h), { id: handoff.id });
    expect(result).toMatchObject({ ok: true, value: { status: "cancelled", error: expect.stringContaining("could not be stopped") } });
    expect(getHandoff(handoff.id)?.error).toContain("its image will not be used");
  });

  it("refuses one whose serving deployment was asked for, naming the deployment to cancel", async () => {
    const { h, handoff } = await begin();
    await h.tick();
    const done = getHandoff(handoff.id);
    const result = await cancelHandoff(ctxOf(h), { id: handoff.id });
    expect(result).toMatchObject({ ok: false, error: { code: "conflict", status: 409 } });
    expect(!result.ok && result.error.message).toContain(`cancel deployment ${done?.servingDeploymentId} there instead`);
    expect(audits.at(-1)?.event).toBe("handoff_cancel_failed");
  });

  it("refuses one that is already over, one that does not exist, one of another server, and a credential that cannot deploy", async () => {
    builder.autoFinish(false);
    const { h, handoff } = await begin();
    await cancelHandoff(ctxOf(h), { id: handoff.id });
    expect(await cancelHandoff(ctxOf(h), { id: handoff.id })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await cancelHandoff(ctxOf(h), { id: "h-000000000000" })).toMatchObject({ ok: false, error: { code: "not_found", status: 404 } });
    expect(await cancelHandoff(ctxOf(h), { id: "../x" })).toMatchObject({ ok: false, error: { code: "invalid" } });

    const other = await begin(h);
    expect(await cancelHandoff(ctxOf(h, { server: { id: "s2", name: "serving-2" } }), { id: other.handoff.id })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await cancelHandoff(ctxOf(h, { scope: "read" }), { id: other.handoff.id })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(getHandoff(other.handoff.id)?.status).toBe("building");
  });
});

describe("the record", () => {
  it("lists the handoffs newest first, narrowed by service and state", async () => {
    builder.autoFinish(false);
    const first = await begin();
    await cancelHandoff(ctxOf(first.h), { id: first.handoff.id });
    clock += 1000;
    const second = await begin(first.h);
    expect(listHandoffs(10).map((r) => r.id)).toEqual([second.handoff.id, first.handoff.id]);
    expect(listHandoffs(10, { status: "cancelled" }).map((r) => r.id)).toEqual([first.handoff.id]);
    expect(listHandoffs(10, { service: "api" })).toEqual([]);
    expect(listHandoffs(1)).toHaveLength(1);
  });

  it("allows one in flight per service of a server, in the table itself", () => {
    const insert = db().prepare(
      "INSERT INTO handoffs (id, created_at, updated_at, serving_server_id, serving_server_name, builder_server_id, builder_server_name, project, service, env, sha, trigger, actor, status) VALUES (?, 1, 1, 's1', 'serving', 'b1', 'builder', 'shop', 'web', 'production', 'abc', 'api', 'dashboard', ?)",
    );
    insert.run("h-000000000001", "building");
    expect(() => insert.run("h-000000000002", "transferring")).toThrow(/UNIQUE/);
    insert.run("h-000000000003", "failed");
    insert.run("h-000000000004", "done");
    expect(() => insert.run("h-000000000005", "exploded")).toThrow(/CHECK/);
  });
});
