import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./fake-agent";
import { environment, project, service } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-handoff-api-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
process.env.KEELSON_AGENT_BIN_DIR = dir;

const { db } = await import("@/lib/db");
const tokens = await import("@/lib/api-tokens");
const servers = await import("@/lib/servers");
const store = await import("@/lib/auth/store");
const { handle } = await import("@/lib/api-v1");
const { SERVER_ROUTES } = await import("@/lib/api-v1-core");
const { handoffs } = await import("@/lib/handoff");

// What a client of the operator API sees of a build handed to another server: the 202, the records, the cancel and who may see them,
// through the real engine (the dashboard's servers, its fleet cache) against two in-memory agents.

let serving: FakeAgent;
let builder: FakeAgent;
let servingId: string;
let builderId: string;

const SHA = "c".repeat(40);
const REF = encodeURIComponent("shop/web@production");

const mint = (over: Partial<{ name: string; scope: "read" | "deploy" | "config"; servers: string[] | null }> = {}) => tokens.createApiToken({ name: "ci", scope: "deploy", servers: null, projects: null, days: 30, ...over }).token;

function call(method: string, pathAndQuery: string, token: string, body?: unknown): Promise<Response> {
  return handle(new Request(`http://dash/api/v1/${pathAndQuery}`, { method, headers: { Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }));
}
const json = async <T = Record<string, unknown>>(res: Response): Promise<T> => (await res.json()) as T;
const startBuild = (token: string, body: Record<string, unknown> = { sha: SHA, branch: "main" }) => call("POST", `servers/${servingId}/services/${REF}/deployments`, token, body);

beforeAll(async () => {
  serving = await FakeAgent.start({ name: "vps-1" });
  builder = await FakeAgent.start({ name: "humand", token: "builder-read", deploySecret: "builder-secret" });
  servingId = servers.createServer({ name: "vps-1", url: serving.url, token: serving.token, deploySecret: serving.deploySecret });
  builderId = servers.createServer({ name: "humand", url: builder.url, token: builder.token, deploySecret: builder.deploySecret });
});
afterAll(async () => {
  await serving.close();
  await builder.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  for (const table of ["api_tokens", "audit_log", "login_failures", "handoffs"]) db().exec(`DELETE FROM ${table}`);
  for (const [fake, over] of [
    [serving, { build_on: "humand" }],
    [builder, { build_only: true, version: undefined, state: "stopped" as const }],
  ] as const) {
    fake.requests.length = 0;
    fake.autoFinish(true);
    fake.state.deployments = [];
    fake.state.artifacts.clear();
    fake.state.projects = [project({ environments: [environment({ services: ["web"] })], services: [service({ service: "web", version: "v2", ...over })] })];
  }
});

describe("POST /servers/{server}/services/{ref}/deployments for a commit of a service that builds elsewhere", () => {
  it("answers 202 with the handoff and starts the build on the builder, not a deployment of the serving server", async () => {
    const res = await startBuild(mint());
    expect(res.status).toBe(202);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await json<Record<string, unknown>>(res);
    expect(body).toMatchObject({
      kind: "handoff",
      status: "building",
      ref: "shop/web@production",
      sha: SHA,
      branch: "main",
      serving: { id: servingId, name: "vps-1" },
      builder: { id: builderId, name: "humand", deployment_id: builder.state.deployments[0].id },
      message: expect.stringContaining("Building web on humand"),
    });
    expect(body.id).toMatch(/^h-[0-9a-f]{12}$/);
    expect(serving.writes).toEqual([]);
    expect(builder.writes.filter((r) => r.path.endsWith("/deployments"))).toHaveLength(1);
    expect(store.recentAudit(5).map((e) => e.event)).toContain("handoff_start");
  });

  it("answers 202 for a second commit while one is running, which waits its turn, and the other writes keep their usual answers", async () => {
    builder.autoFinish(false);
    const token = mint();
    expect((await startBuild(token)).status).toBe(202);
    const again = await startBuild(token, { sha: "d".repeat(40) });
    expect(again.status).toBe(202);
    expect(await json(again)).toMatchObject({ status: "waiting", sha: "d".repeat(40) });
    // A version is not a commit: it goes straight to the serving server, handoff or not.
    const version = await startBuild(token, { version: "v3" });
    expect(version.status).toBe(200);
    expect(await json(version)).toMatchObject({ version: "v3", status: expect.any(String) });
  });

  it("answers 409 before doing anything when no registered server has the name build.on gives", async () => {
    serving.state.projects[0].services[0].build_on = "nowhere";
    const res = await startBuild(mint());
    expect(res.status).toBe(409);
    expect((await json<{ error: string }>(res)).error).toContain("no server named nowhere is registered");
    expect(serving.writes).toEqual([]);
    expect(builder.requests).toEqual([]);
  });

  it("is a deploy-scope write", async () => {
    expect((await startBuild(mint({ scope: "read" }))).status).toBe(403);
    expect(builder.requests).toEqual([]);
  });
});

describe("GET /handoffs and GET /handoffs/{id}", () => {
  it("lists what the dashboard handed over, newest first, and shows it ending when the worker has carried it through", async () => {
    const token = mint({ name: "reader", scope: "read" });
    const started = await json<{ id: string }>(await startBuild(mint()));

    const listed = await json<{ handoffs: { id: string; status: string }[] }>(await call("GET", "handoffs", token));
    expect(listed.handoffs.map((h) => h.id)).toEqual([started.id]);
    expect(listed.handoffs[0].status).toBe("building");

    await handoffs().tick();

    const one = await json<{ status: string; version: string; serving: { deployment_id: string } }>(await call("GET", `handoffs/${started.id}`, token));
    expect(one).toMatchObject({ status: "done", version: `keelson-local/web:${SHA}`, serving: { deployment_id: serving.state.deployments[0].id } });
    expect((await json<{ handoffs: unknown[] }>(await call("GET", "handoffs?status=failed", token))).handoffs).toEqual([]);
    expect((await json<{ handoffs: unknown[] }>(await call("GET", "handoffs?service=web&project=shop&env=production", token))).handoffs).toHaveLength(1);
  });

  it("checks its query, and answers 404 to an id that is not one or that nobody has", async () => {
    const token = mint({ name: "reader", scope: "read" });
    for (const q of ["limit=0", "limit=201", "status=bogus"]) expect((await call("GET", `handoffs?${q}`, token)).status, q).toBe(400);
    expect((await call("GET", "handoffs/h-000000000000", token)).status).toBe(404);
    expect((await call("GET", "handoffs/nope", token)).status).toBe(404);
  });

  it("shows a token only the handoffs of the servers it may see", async () => {
    const started = await json<{ id: string }>(await startBuild(mint()));
    const onServing = mint({ name: "on-serving", scope: "read", servers: [servingId] });
    const onBuilder = mint({ name: "on-builder", scope: "read", servers: [builderId] });

    expect((await json<{ handoffs: unknown[] }>(await call("GET", "handoffs", onServing))).handoffs).toHaveLength(1);
    expect((await call("GET", `handoffs/${started.id}`, onServing)).status).toBe(200);
    expect((await json<{ handoffs: unknown[] }>(await call("GET", "handoffs", onBuilder))).handoffs).toEqual([]);
    expect((await call("GET", `handoffs/${started.id}`, onBuilder)).status).toBe(404);
    expect((await json<{ handoffs: unknown[] }>(await call("GET", `handoffs?server=${servingId}`, onBuilder))).handoffs).toEqual([]);
  });
});

describe("POST /servers/{server}/handoffs/{id}/cancel", () => {
  it("cancels a handoff that is building: the builder's build is stopped and the serving server is not touched", async () => {
    builder.autoFinish(false);
    const started = await json<{ id: string }>(await startBuild(mint()));

    const res = await call("POST", `servers/${servingId}/handoffs/${started.id}/cancel`, mint({ name: "second" }), {});

    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ id: started.id, status: "cancelled" });
    expect(builder.state.deployments[0].status).toBe("cancelled");
    expect(serving.writes).toEqual([]);
    expect(store.recentAudit(5).map((e) => e.event)).toContain("handoff_cancel");
    // It is over: cancelling it again is a conflict.
    expect((await call("POST", `servers/${servingId}/handoffs/${started.id}/cancel`, mint({ name: "third" }), {})).status).toBe(409);
  });

  it("is a deploy-scope write on the serving server, and finds only that server's handoffs", async () => {
    builder.autoFinish(false);
    const started = await json<{ id: string }>(await startBuild(mint()));
    expect((await call("POST", `servers/${servingId}/handoffs/${started.id}/cancel`, mint({ name: "reader", scope: "read" }), {})).status).toBe(403);
    expect((await call("POST", `servers/${servingId}/handoffs/${started.id}/cancel`, mint({ name: "elsewhere", servers: [builderId] }), {})).status).toBe(403);
    expect((await call("POST", `servers/${builderId}/handoffs/${started.id}/cancel`, mint({ name: "wrong-server" }), {})).status).toBe(404);
    const route = SERVER_ROUTES.find((r) => r.pattern === "servers/{server}/handoffs/{id}/cancel");
    expect(route).toMatchObject({ method: "POST", scope: "deploy" });
  });
});
