import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer as listen } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Deployment } from "@/contract/types";
import { FakeAgent } from "./fake-agent";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-api-v1-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
process.env.KEELSON_AGENT_BIN_DIR = dir;

const { db } = await import("@/lib/db");
const tokens = await import("@/lib/api-tokens");
const servers = await import("@/lib/servers");
const store = await import("@/lib/auth/store");
const { handle } = await import("@/lib/api-v1");
const { SERVER_ROUTES } = await import("@/lib/api-v1-core");
const { LOG_BYTES_MAX } = await import("@/lib/api-v1-streams");

// The API as Next calls it: one Request to the single catch-all, against real in-memory agents (tests/fake-agent.ts) over HTTP.

let alpha: FakeAgent;
let bravo: FakeAgent;
let alphaId: string;
let bravoId: string;
let deadId: string;

const mint = (over: Partial<{ name: string; scope: "read" | "deploy" | "config"; servers: string[] | null; projects: string[] | null; days: number }> = {}, now = Date.now()) =>
  tokens.createApiToken({ name: "ci", scope: "read", servers: null, projects: null, days: 30, ...over }, now);

interface Options {
  body?: unknown;
  headers?: Record<string, string>;
  raw?: string;
}

/** A call of the API; `token` null sends no credential. */
function call(method: string, pathAndQuery: string, token: string | null, opts: Options = {}): Promise<Response> {
  const body = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  return handle(new Request(`http://dash/api/v1/${pathAndQuery}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...opts.headers }, body }));
}
const get = (p: string, token: string | null, headers?: Record<string, string>) => call("GET", p, token, { headers });
const json = async <T = Record<string, unknown>>(res: Response): Promise<T> => (await res.json()) as T;

const REF = encodeURIComponent("shop/web@production");

beforeAll(async () => {
  alpha = await FakeAgent.start({ name: "alpha" });
  bravo = await FakeAgent.start({ name: "bravo" });
  alphaId = servers.createServer({ name: "alpha", url: alpha.url, token: alpha.token, deploySecret: alpha.deploySecret });
  bravoId = servers.createServer({ name: "bravo", url: bravo.url, token: bravo.token });
  // A port that was free a moment ago and has nobody listening: connection refused.
  const probe = listen();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const closedPort = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  deadId = servers.createServer({ name: "dead", url: `http://127.0.0.1:${closedPort}`, token: "x".repeat(32), deploySecret: "y".repeat(32) });
});
afterAll(async () => {
  await alpha.close();
  await bravo.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  for (const table of ["api_tokens", "audit_log", "login_failures"]) db().exec(`DELETE FROM ${table}`);
  alpha.requests.length = 0;
  bravo.requests.length = 0;
});
afterEach(() => {
  alpha.setDown(false);
  alpha.state.logs.length = 0;
  delete process.env.KEELSON_TRUST_PROXY;
});

describe("authentication", () => {
  it("answers every kind of bad token with the same 401, uncached, and does not tell them apart", async () => {
    const revoked = mint({ name: "revoked" });
    tokens.revokeApiToken(revoked.record.id);
    const expired = mint({ name: "expired", days: 1 }, Date.now() - 2 * 24 * 60 * 60 * 1000);
    const cases: [string, string | null][] = [
      ["no header", null],
      ["unknown", "kst_" + "A".repeat(43)],
      ["revoked", revoked.token],
      ["expired", expired.token],
    ];
    const bodies = new Set<string>();
    for (const [label, token] of cases) {
      const res = await get("servers", token);
      expect(res.status, label).toBe(401);
      expect(res.headers.get("cache-control"), label).toBe("no-store");
      expect(res.headers.get("www-authenticate"), label).toMatch(/^Bearer/);
      bodies.add(await res.text());
    }
    const malformed = await get("servers", null, { Authorization: "Basic abc" });
    expect(malformed.status).toBe(401);
    bodies.add(await malformed.text());
    expect([...bodies]).toEqual(['{"error":"unauthorized"}']);
  });

  it("does not audit a 401 line by line, and counts it for the throttle", async () => {
    for (let i = 0; i < 3; i++) await get("servers", null);
    expect(store.recentAudit(10)).toEqual([]);
    expect(store.isLoginBlocked("api:local")).toBe(false);
    for (let i = 0; i < 2; i++) await get("servers", null);
    expect(store.isLoginBlocked("api:local")).toBe(true);
  });

  it("answers a client that failed five times with 429 and Retry-After, valid token or not, but only that client", async () => {
    process.env.KEELSON_TRUST_PROXY = "true";
    const { token } = mint();
    for (let i = 0; i < 5; i++) expect((await get("servers", null, { "x-forwarded-for": "203.0.113.9" })).status).toBe(401);
    const blocked = await get("servers", token, { "x-forwarded-for": "203.0.113.9" });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(Number(blocked.headers.get("retry-after"))).toBeLessThanOrEqual(15 * 60);
    expect(await json(blocked)).toEqual({ error: "too many failed attempts" });
    expect((await get("servers", token, { "x-forwarded-for": "198.51.100.1" })).status).toBe(200);
    // The sign-in throttle of that address is a different key: guessing tokens cannot lock the operator out.
    expect(store.isLoginBlocked("203.0.113.9")).toBe(false);
  });

  it("records a use, at most once a minute", async () => {
    const { token, record } = mint();
    await get("servers", token);
    const first = tokens.getApiToken(record.id)!;
    expect(first.lastUsedAt).not.toBeNull();
    expect(first.lastUsedIp).toBe("local");
    await get("servers", token);
    expect(tokens.getApiToken(record.id)!.lastUsedAt).toBe(first.lastUsedAt);
  });

  it("takes a revocation into account on the very next call", async () => {
    const { token, record } = mint();
    expect((await get("servers", token)).status).toBe(200);
    tokens.revokeApiToken(record.id);
    expect((await get("servers", token)).status).toBe(401);
  });

  it("answers 404 for a path that is not the API's and 405 with Allow for a method that is not a route's, whoever asks", async () => {
    const { token } = mint();
    expect((await get("nothing/here", token)).status).toBe(404);
    expect((await get("servers/a%5Cb/projects", token)).status).toBe(404);
    const wrong = await call("DELETE", "servers", token);
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("GET");
  });
});

/** Every write route of the table, with a path a server of the test answers. */
const fill = (pattern: string, server: string): string =>
  pattern
    .replace("{server}", server)
    .replace("{ref}", REF)
    .replace("{project}", "shop")
    .replace("{id}", "1")
    .replace("{pr}", "pr-1")
    .replace("{container}", "c1")
    .replace("{type}", "telegram")
    .replace("{name}", "ops");
const WRITES = SERVER_ROUTES.filter((r) => r.method !== "GET");

describe("scopes on every write route", () => {
  let scratch: FakeAgent;
  let scratchId: string;
  // The matrix fires every write, empty: it gets an agent of its own, so what some of them do (a rollback, a deletion) touches nothing else.
  beforeAll(async () => {
    scratch = await FakeAgent.start({ name: "scratch" });
    scratchId = servers.createServer({ name: "scratch", url: scratch.url, token: scratch.token, deploySecret: scratch.deploySecret });
  });
  afterAll(async () => {
    servers.deleteServer(scratchId);
    await scratch.close();
  });
  beforeEach(() => scratch.requests.splice(0));

  it("has writes of the three kinds of scope the table says: deployments are deploy's, configuration and secrets are config's", () => {
    const scopeOf = (method: string, pattern: string) => WRITES.find((r) => r.method === method && r.pattern === pattern)?.scope;
    expect(scopeOf("POST", "servers/{server}/services/{ref}/deployments")).toBe("deploy");
    expect(scopeOf("POST", "servers/{server}/services/{ref}/rollback")).toBe("deploy");
    expect(scopeOf("PUT", "servers/{server}/projects/{project}/config")).toBe("config");
    expect(scopeOf("PATCH", "servers/{server}/server/config")).toBe("config");
    expect(scopeOf("PUT", "servers/{server}/secrets")).toBe("config");
    expect(scopeOf("DELETE", "servers/{server}/projects/{project}")).toBe("config");
    expect(WRITES.some((r) => r.scope === "deploy")).toBe(true);
    expect(WRITES.some((r) => r.scope === "config")).toBe(true);
    expect(WRITES.some((r) => r.scope === "read")).toBe(false);
  });

  it("refuses a read token every write with a 403 audited as api_denied under the token's name, and asks the agent nothing", async () => {
    const { token } = mint({ name: "reader", scope: "read" });
    for (const r of WRITES) {
      const res = await call(r.method, fill(r.pattern, scratchId), token, { body: {} });
      expect(res.status, `${r.method} ${r.pattern}`).toBe(403);
      expect((await json<{ error: string }>(res)).error).toMatch(/^forbidden: /);
    }
    expect(scratch.writes).toEqual([]);
    const lines = store.recentAudit(500);
    expect(lines).toHaveLength(WRITES.length);
    for (const line of lines) expect([line.event, line.actor]).toEqual(["api_denied", "token:reader"]);
  });

  it("lets a deploy token do the deploy writes and refuses it the config ones, audited, before the agent is asked", async () => {
    const { token } = mint({ name: "shipper", scope: "deploy" });
    for (const r of WRITES) {
      const res = await call(r.method, fill(r.pattern, scratchId), token, { body: {} });
      if (r.scope === "config") expect(res.status, `${r.method} ${r.pattern}`).toBe(403);
      else expect(res.status, `${r.method} ${r.pattern}`).not.toBe(403);
    }
    const denied = store.recentAudit(500).filter((e) => e.event === "api_denied");
    expect(denied).toHaveLength(WRITES.filter((r) => r.scope === "config").length);
    expect(denied.every((e) => e.actor === "token:shipper")).toBe(true);
  });

  it("lets a config token pass every write route", async () => {
    const { token } = mint({ scope: "config" });
    for (const r of WRITES) {
      const res = await call(r.method, fill(r.pattern, scratchId), token, { body: {} });
      expect(res.status, `${r.method} ${r.pattern}`).not.toBe(403);
    }
    expect(store.recentAudit(500).filter((e) => e.event === "api_denied")).toEqual([]);
  });
});

describe("server limits", () => {
  it("refuses a token limited to other servers on every route about a server, 403 even for a server that does not exist", async () => {
    const { token } = mint({ name: "narrow", scope: "config", servers: [bravoId] });
    const routes = [...SERVER_ROUTES];
    for (const r of routes) {
      for (const server of [alphaId, "nonexistent"]) {
        const res = await call(r.method, fill(r.pattern, server), token, r.method === "GET" ? {} : { body: {} });
        expect(res.status, `${r.method} ${r.pattern} on ${server}`).toBe(403);
      }
    }
    expect((await get("servers/nonexistent", token)).status).toBe(403);
    expect(alpha.writes).toEqual([]);
    const lines = store.recentAudit(2000);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((e) => e.event === "api_denied" && e.actor === "token:narrow")).toBe(true);
  });

  it("answers 404 for a server that does not exist to a token that could see any", async () => {
    const { token } = mint();
    expect((await get("servers/nonexistent", token)).status).toBe(404);
    expect((await get("servers/nonexistent/projects", token)).status).toBe(404);
    expect((await call("POST", `servers/nonexistent/services/${REF}/actions`, mint({ name: "d", scope: "deploy" }).token, { body: { action: "stop" } })).status).toBe(404);
  });

  it("shows a limited token only its servers, in the list and in the projects", async () => {
    const { token } = mint({ servers: [bravoId] });
    const list = await json<{ servers: { id: string }[] }>(await get("servers", token));
    expect(list.servers.map((s) => s.id)).toEqual([bravoId]);
    const projects = await json<{ projects: { placements: { server: { id: string } }[] }[]; unreachable: unknown[] }>(await get("projects", token));
    const placed = projects.projects.flatMap((p) => p.placements.map((pl) => pl.server.id));
    expect(placed.length).toBeGreaterThan(0);
    expect(new Set(placed)).toEqual(new Set([bravoId]));
    expect(projects.unreachable).toEqual([]);
    const all = await json<{ servers: unknown[] }>(await get("servers", mint({ name: "all" }).token));
    expect(all.servers).toHaveLength(3);
  });

  it("keeps the dashboard's audit log from a token limited to some servers (403, audited), and gives it to an unlimited one", async () => {
    const limited = mint({ name: "limited", servers: [alphaId] });
    expect((await get("audit", limited.token)).status).toBe(403);
    expect(store.recentAudit(5)[0]).toMatchObject({ event: "api_denied", actor: "token:limited" });
    expect((await get("audit", mint({ name: "everything" }).token)).status).toBe(200);
  });

  it("lets a token limited to a server use it", async () => {
    const { token } = mint({ servers: [alphaId] });
    expect((await get(`servers/${alphaId}/system`, token)).status).toBe(200);
    expect((await get(`servers/${alphaId}`, token)).status).toBe(200);
  });
});

describe("project limits", () => {
  const OTHER = encodeURIComponent("other/web@production");

  it("lets a token use its project and no other, and says so in the audit log", async () => {
    const { token } = mint({ name: "shop-ci", scope: "deploy", projects: ["shop"] });
    expect((await get(`servers/${alphaId}/services/${REF}`, token)).status).toBe(200);
    expect((await call("POST", `servers/${alphaId}/services/${REF}/actions`, token, { body: { action: "restart" } })).status).toBe(200);
    const before = alpha.requests.length;
    expect((await get(`servers/${alphaId}/services/${OTHER}`, token)).status).toBe(403);
    expect((await call("POST", `servers/${alphaId}/services/${OTHER}/deployments`, token, { body: { tag: "2" } })).status).toBe(403);
    expect((await get(`servers/${alphaId}/projects/other/config`, token)).status).toBe(403);
    expect(alpha.requests.length).toBe(before);
    expect(store.recentAudit(1)[0]).toMatchObject({ event: "api_denied", actor: "token:shop-ci" });
  });

  it("does not show the server, its settings or its list of everything", async () => {
    const { token } = mint({ scope: "deploy", projects: ["shop"] });
    for (const path of ["system", "server/config", "server/proxy", "server/observed", "secrets", "connections", "audit", "projects"]) expect((await get(`servers/${alphaId}/${path}`, token)).status, path).toBe(403);
    expect((await get("audit", token)).status).toBe(403);
    const page = await json<Record<string, unknown> & { projects: { name: string }[] }>(await get(`servers/${alphaId}`, token));
    expect(page.projects.map((p) => p.name)).toEqual(["shop"]);
    for (const key of ["system", "proxy", "observed", "info"]) expect(page, key).not.toHaveProperty(key);
  });

  it("sees only its deployments, whichever way they are asked for", async () => {
    const { token } = mint({ projects: ["blog"], name: "blog" });
    const mine = await json<{ projects: { name: string }[] }>(await get("projects", token));
    expect(mine.projects.every((p) => p.name === "blog")).toBe(true);
    expect((await json<{ deployments: { project: string }[] }>(await get("deployments", token))).deployments.every((d) => d.project === "blog")).toBe(true);
    // One project: the list of a server is narrowed to it. A deployment of another is unknown, not refused.
    await get(`servers/${alphaId}/deployments`, token);
    expect(new URL(alpha.requests.at(-1)!.uri, "http://x").searchParams.get("project")).toBe("blog");
    expect((await get(`servers/${alphaId}/deployments?project=shop`, token)).status).toBe(403);
    const all = await json<{ deployments: { id: string; project: string; server: { id: string } }[] }>(await get("deployments", mint({ name: "all" }).token));
    const theirs = all.deployments.find((d) => d.project === "shop" && d.server.id === alphaId)!;
    expect((await get(`servers/${alphaId}/deployments/${theirs.id}`, token)).status).toBe(404);
    expect((await get(`servers/${alphaId}/deployments/${theirs.id}/events`, token)).status).toBe(404);
    expect((await get(`servers/${alphaId}/deployments/${theirs.id}`, mint({ name: "shop", projects: ["shop"] }).token)).status).toBe(200);
  });
});

describe("the shapes", () => {
  it("lists the servers with their state, and never a credential", async () => {
    const { token } = mint({ scope: "deploy" });
    const res = await get("servers", token);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    for (const secret of [alpha.token, alpha.deploySecret, bravo.token]) expect(text).not.toContain(secret);
    const body = JSON.parse(text) as { servers: Record<string, unknown>[] };
    const byName = Object.fromEntries(body.servers.map((s) => [s.name, s]));
    expect(byName.alpha).toMatchObject({ id: alphaId, url: alpha.url, reach: "up", can_deploy: true });
    expect(byName.bravo).toMatchObject({ reach: "up", can_deploy: false });
    expect(byName.dead).toMatchObject({ id: deadId, reach: "down" });
  });

  it("says can_deploy about the token: a read token deploys nowhere, even on a server that has a deploy secret", async () => {
    const { token } = mint({ scope: "read" });
    const list = await json<{ servers: { can_deploy: boolean }[] }>(await get("servers", token));
    expect(list.servers.map((s) => s.can_deploy)).toEqual([false, false, false]);
    const one = await json<{ can_deploy: boolean }>(await get(`servers/${alphaId}`, token));
    expect(one.can_deploy).toBe(false);
  });

  it("gives what a server's page shows for one server", async () => {
    const { token } = mint();
    const body = await json<{ id: string; name: string; reach: string; info: { name: string }; system: { host: { cpus: number } }; projects: { name: string; services: unknown[] }[]; proxy: unknown; observed: unknown[] }>(await get(`servers/${alphaId}`, token));
    expect(body).toMatchObject({ id: alphaId, name: "alpha", reach: "up", info: { name: "alpha" } });
    expect(body.system.host.cpus).toBe(2);
    expect(body.projects.map((p) => [p.name, p.services.length])).toEqual([["shop", 4]]);
    expect(body.proxy).toBeDefined();
    expect(Array.isArray(body.observed)).toBe(true);
    expect(JSON.stringify(body)).not.toContain(alpha.deploySecret);
  });

  it("groups the projects across servers and names the servers that do not answer", async () => {
    const { token } = mint();
    const body = await json<{ projects: { name: string; placements: { server: { id: string } }[]; environments: { server: { id: string }; env: { name: string } }[] }[]; unreachable: { id: string; name: string }[] }>(await get("projects", token));
    expect(body.projects.map((p) => p.name)).toEqual(["shop"]);
    expect(body.projects[0].placements.map((p) => p.server.id).sort()).toEqual([alphaId, bravoId].sort());
    expect(body.projects[0].environments.filter((e) => e.env.name === "production").map((e) => e.server.id).sort()).toEqual([alphaId, bravoId].sort());
    expect(body.unreachable.map((s) => s.id)).toEqual([deadId]);
  });

  it("merges the deployments of every server, newest first, narrowed by the filters and bounded by the limit", async () => {
    const { token } = mint();
    const all = await json<{ deployments: { id: string; project: string; service: string; status: string; created_at: string; server: { id: string; name: string } }[] }>(await get("deployments", token));
    expect(all.deployments.length).toBeGreaterThanOrEqual(4);
    expect(new Set(all.deployments.map((d) => d.server.id))).toEqual(new Set([alphaId, bravoId]));
    const times = all.deployments.map((d) => Date.parse(d.created_at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    const failed = await json<{ deployments: { status: string; service: string }[] }>(await get("deployments?status=failed&service=worker", token));
    expect(failed.deployments.length).toBeGreaterThan(0);
    expect(failed.deployments.every((d) => d.status === "failed" && d.service === "worker")).toBe(true);
    expect((await json<{ deployments: unknown[] }>(await get("deployments?limit=1", token))).deployments).toHaveLength(1);
    expect((await json<{ deployments: unknown[] }>(await get("deployments?project=nothing", token))).deployments).toEqual([]);
    for (const q of ["limit=0", "limit=201", "limit=abc", "limit=-1"]) expect((await get(`deployments?${q}`, token)).status, q).toBe(400);
  });

  it("lists the dashboard's audit entries with their actor, newest first, at most 200", async () => {
    const { token } = mint();
    store.audit("login", "password", "1.1.1.1");
    store.audit("deployment_deploy", "prod: shop/web@production", "2.2.2.2", "token:ci");
    const body = await json<{ entries: { event: string; actor: string | null; at: string }[] }>(await get("audit?limit=1", token));
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]).toMatchObject({ event: "deployment_deploy", actor: "token:ci" });
    expect(Number.isNaN(Date.parse(body.entries[0].at))).toBe(false);
    expect((await get("audit?limit=201", token)).status).toBe(400);
    expect((await get("audit?limit=0", token)).status).toBe(400);
  });

  it("passes the agent's JSON through for the reads of a server", async () => {
    const { token } = mint();
    const base = `servers/${alphaId}`;
    expect(await json(await get(`${base}/system`, token))).toEqual(JSON.parse(JSON.stringify(alpha.state.system)));
    expect(await json(await get(`${base}/capabilities`, token))).toEqual(alpha.state.capabilities);
    const service = await json<{ project: string; service: string; env: string }>(await get(`${base}/services/${REF}`, token));
    expect(service).toMatchObject({ project: "shop", service: "web", env: "production" });
    const projects = await json<{ items: { name: string }[] }>(await get(`${base}/projects`, token));
    expect(projects.items.map((p) => p.name)).toEqual(["shop"]);
    expect(await json<{ type: string }>(await get(`${base}/server/proxy`, token))).toMatchObject({ type: "caddy", in_sync: true });
    expect((await get(`${base}/services/not-a-ref`, token)).status).toBe(400);
    expect((await get(`${base}/services/${encodeURIComponent("shop/web@nowhere")}`, token)).status).toBe(404);
  });

  it("passes the query to the agent", async () => {
    const { token } = mint();
    await get(`servers/${alphaId}/deployments?status=failed&limit=5`, token);
    const seen = alpha.requests.filter((r) => r.path === "/v2/deployments").map((r) => Object.fromEntries(new URL(r.uri, "http://x").searchParams));
    expect(seen).toContainEqual({ status: "failed", limit: "5" });
  });

  it("answers 502 with the reason for an agent that cannot be reached, and 503 for one that says it is not available", async () => {
    const { token } = mint();
    const dead = await get(`servers/${deadId}/system`, token);
    expect(dead.status).toBe(502);
    const body = await json<{ error: string; code: string }>(dead);
    expect(body.error).not.toBe("");
    expect(body.code).toBe("unreachable");
    expect(JSON.stringify(body)).not.toContain("x".repeat(32));
    alpha.setDown(true);
    const unavailable = await get(`servers/${alphaId}/system`, token);
    expect(unavailable.status).toBe(503);
    expect((await json<{ code: string }>(unavailable)).code).toBe("unavailable");
  });
});

describe("logs and a deployment's events", () => {
  const lines = (n: number, size = 10) => Array.from({ length: n }, (_, i) => ({ time: `2026-11-20T12:00:${String(i % 60).padStart(2, "0")}Z`, stream: "stdout" as const, line: `line ${i} ${"x".repeat(size)}\n` }));
  const logs = (query = "") => `servers/${alphaId}/services/${REF}/logs${query}`;

  it("returns the log as plain lines, newest last, with no trailing newline", async () => {
    const { token } = mint();
    alpha.state.logs.push(...lines(3));
    const res = await get(logs(), token);
    expect(res.status).toBe(200);
    const body = await json<{ lines: string[]; truncated: boolean }>(res);
    expect(body.truncated).toBe(false);
    expect(body.lines).toHaveLength(3);
    expect(body.lines[0]).toBe(`2026-11-20T12:00:00Z line 0 ${"x".repeat(10)}`);
    expect(body.lines[2]).toContain("line 2");
  });

  it("asks the agent for 200 lines by default, and takes the tail and stream asked for", async () => {
    const { token } = mint();
    await get(logs(), token);
    await get(logs("?tail=5&stream=stderr"), token);
    const asked = alpha.requests.filter((r) => r.path.endsWith("/logs")).map((r) => new URL(r.uri, "http://x").searchParams);
    expect(asked[0].get("tail")).toBe("200");
    expect([asked[1].get("tail"), asked[1].get("stream")]).toEqual(["5", "stderr"]);
  });

  it("stops at the tail asked for", async () => {
    const { token } = mint();
    alpha.state.logs.push(...lines(10));
    const body = await json<{ lines: string[] }>(await get(logs("?tail=4"), token));
    expect(body.lines).toHaveLength(4);
  });

  it("refuses a tail or a stream out of bounds", async () => {
    const { token } = mint();
    for (const q of ["?tail=0", "?tail=1001", "?tail=abc", "?stream=other"]) expect((await get(logs(q), token)).status, q).toBe(400);
  });

  it("cuts a line that is too long, and says so", async () => {
    const { token } = mint();
    alpha.state.logs.push({ time: "t", stream: "stdout", line: "y".repeat(10_000) });
    const body = await json<{ lines: string[]; truncated: boolean }>(await get(logs(), token));
    expect(body.truncated).toBe(true);
    expect(body.lines[0].length).toBeLessThan(8_300);
    expect(body.lines[0].endsWith("…")).toBe(true);
  });

  it("keeps at most LOG_BYTES_MAX bytes, dropping the oldest lines first", async () => {
    const { token } = mint();
    alpha.state.logs.push(...lines(900, 1000));
    const body = await json<{ lines: string[]; truncated: boolean }>(await get(logs("?tail=1000"), token));
    expect(body.truncated).toBe(true);
    expect(body.lines.length).toBeLessThan(900);
    expect(body.lines.reduce((n, l) => n + Buffer.byteLength(l) + 1, 0)).toBeLessThanOrEqual(LOG_BYTES_MAX);
    expect(body.lines.at(-1)).toContain("line 899");
  });

  it("collects a deployment's events, from `after`", async () => {
    const { token } = mint();
    const all = await json<{ events: { seq: number; message: string }[]; truncated: boolean }>(await get(`servers/${alphaId}/deployments/d-1/events`, token));
    expect(all.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(all.truncated).toBe(false);
    const rest = await json<{ events: { seq: number }[] }>(await get(`servers/${alphaId}/deployments/d-1/events?after=2`, token));
    expect(rest.events.map((e) => e.seq)).toEqual([3]);
    expect((await get(`servers/${alphaId}/deployments/d-1/events?after=x`, token)).status).toBe(400);
  });

  it("stops at 500 events and says there are more", async () => {
    const { token } = mint();
    alpha.state.deploymentEvents.set("d-big", Array.from({ length: 520 }, (_, i) => ({ seq: i + 1, time: "t", level: "info" as const, message: `m${i}` })));
    const body = await json<{ events: unknown[]; truncated: boolean }>(await get(`servers/${alphaId}/deployments/d-big/events`, token));
    expect(body.events).toHaveLength(500);
    expect(body.truncated).toBe(true);
  });
});

describe("writes", () => {
  const deployments = (agent: FakeAgent) => agent.writes.filter((r) => r.method === "POST" && r.path.endsWith("/deployments"));
  const deployPath = (id: string) => `servers/${id}/services/${REF}/deployments`;

  it("deploys with the signed request, tells the agent who asks, and audits it under the token", async () => {
    const { token } = mint({ name: "ci-bot", scope: "deploy" });
    const res = await call("POST", deployPath(alphaId), token, { body: { tag: "v9" } });
    expect(res.status).toBe(200);
    const created = await json<Deployment>(res);
    expect(created).toMatchObject({ project: "shop", service: "web", version: "v9" });
    const sent = deployments(alpha);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].body)).toMatchObject({ tag: "v9", trigger: "api" });
    expect(sent[0].headers["x-keelson-signature"]).toBeTruthy();
    expect(sent[0].headers["x-keelson-actor"]).toBe("token:ci-bot");
    expect(created.actor).toBe("token:ci-bot");
    const line = store.recentAudit(5).find((e) => e.event === "deployment_deploy")!;
    expect(line).toMatchObject({ actor: "token:ci-bot", ip: "local" });
    expect(line.detail).toContain("shop/web@production");
    expect(line.detail).toContain("v9");
  });

  it("sends a token name that is not ASCII to the agent as printable ASCII, and keeps it whole in the dashboard's log", async () => {
    const { token } = mint({ name: "déploiement ✓", scope: "deploy" });
    await call("POST", deployPath(alphaId), token, { body: { tag: "v10" } });
    const sent = deployments(alpha).at(-1)!;
    expect(sent.headers["x-keelson-actor"]).toMatch(/^token:d\?ploiement \?$/);
    expect(store.recentAudit(5).find((e) => e.event === "deployment_deploy")!.actor).toBe("token:déploiement ✓");
  });

  it("passes the Idempotency-Key to the agent, which answers a repeat with the first result", async () => {
    const { token } = mint({ scope: "deploy" });
    const headers = { "Idempotency-Key": "release-42" };
    const first = await json<Deployment>(await call("POST", deployPath(alphaId), token, { body: { tag: "v11" }, headers }));
    const second = await json<Deployment>(await call("POST", deployPath(alphaId), token, { body: { tag: "v11" }, headers }));
    expect(second.id).toBe(first.id);
    expect(deployments(alpha).every((r) => r.headers["idempotency-key"] === "release-42")).toBe(true);
  });

  it("refuses an Idempotency-Key that is not 1 to 128 printable characters, before anything is asked", async () => {
    const { token } = mint({ scope: "deploy" });
    for (const key of ["has space", "x".repeat(129), "tab\there", ""]) {
      const res = await call("POST", deployPath(alphaId), token, { body: { tag: "v1" }, headers: { "Idempotency-Key": key } });
      expect(res.status, JSON.stringify(key)).toBe(400);
    }
    expect(alpha.writes).toEqual([]);
  });

  it("refuses a body with an unknown field, a wrong type, or that is not JSON, with a 400 and without asking the agent", async () => {
    const { token } = mint({ scope: "deploy" });
    const typo = await call("POST", deployPath(alphaId), token, { body: { tag: "v1", tg: "v2" } });
    expect(typo.status).toBe(400);
    expect(await json(typo)).toMatchObject({ code: "invalid", issues: [{ path: "tg" }] });
    const wrong = await call("POST", deployPath(alphaId), token, { body: { tag: 5 } });
    expect(wrong.status).toBe(400);
    expect(await json(wrong)).toMatchObject({ code: "invalid", issues: [{ path: "tag" }] });
    expect((await call("POST", deployPath(alphaId), token, { raw: "{not json" })).status).toBe(400);
    expect((await call("POST", deployPath(alphaId), token, { body: ["tag"] })).status).toBe(400);
    expect((await call("POST", deployPath(alphaId), token, { body: { tag: "v1", digest: `sha256:${"a".repeat(64)}` } })).status).toBe(400);
    expect((await call("POST", `servers/${alphaId}/services/not-a-ref/deployments`, token, { body: { tag: "v1" } })).status).toBe(400);
    expect(alpha.writes).toEqual([]);
  });

  it("refuses a body that is too long with a 413", async () => {
    const { token } = mint({ scope: "deploy" });
    const res = await call("POST", deployPath(alphaId), token, { raw: JSON.stringify({ tag: "x".repeat(1024 * 1024 + 1) }) });
    expect(res.status).toBe(413);
    expect(alpha.writes).toEqual([]);
  });

  it("audits the agent's refusal as a failure, and tells the caller what the agent said", async () => {
    const { token } = mint({ name: "ci-bot", scope: "deploy" });
    alpha.state.projects[0].services[1].previous_version = undefined;
    const res = await call("POST", `servers/${alphaId}/services/${encodeURIComponent("shop/worker@production")}/rollback`, token);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: "conflict", error: "there is no version to go back to" });
    const line = store.recentAudit(5)[0];
    expect(line).toMatchObject({ event: "deployment_rollback_failed", actor: "token:ci-bot" });
    expect(line.detail).toContain("conflict");
  });

  it("answers 502 and audits a failure for an agent that cannot be reached", async () => {
    const { token } = mint({ scope: "deploy" });
    const res = await call("POST", deployPath(deadId), token, { body: { tag: "v1" } });
    expect(res.status).toBe(502);
    expect((await json<{ code: string }>(res)).code).toBe("unreachable");
    expect(store.recentAudit(5)[0]).toMatchObject({ event: "deployment_deploy_failed", actor: "token:ci" });
  });

  it("acts on a service and answers what the agent answers", async () => {
    const { token } = mint({ scope: "deploy" });
    const res = await call("POST", `servers/${alphaId}/services/${REF}/actions`, token, { body: { action: "stop" } });
    expect(res.status).toBe(200);
    expect((await json<{ state: string }>(res)).state).toBe("stopped");
    expect(alpha.find("shop", "web").state).toBe("stopped");
    await call("POST", `servers/${alphaId}/services/${REF}/actions`, token, { body: { action: "start" } });
  });

  it("changes a project's file with its base_hash: a PATCH on the current hash applies, a stale one is a 409 with the hash now", async () => {
    const { token } = mint({ scope: "config" });
    const url = `servers/${alphaId}/projects/shop/config`;
    const current = await json<{ hash: string; content: string }>(await get(url, token));
    const stale = await call("PATCH", url, token, { body: { ops: [{ op: "set", path: "services.web.replicas", value: 2 }], base_hash: "0".repeat(32) } });
    expect(stale.status).toBe(409);
    expect(await json(stale)).toMatchObject({ code: "changed", hash: current.hash });
    expect(store.recentAudit(5)[0].event).toMatch(/_failed$/);
    const applied = await call("PATCH", url, token, { body: { ops: [{ op: "set", path: "services.web.replicas", value: 2 }], base_hash: current.hash, comment: "more web" } });
    expect(applied.status).toBe(200);
    const next = await json<{ hash: string }>(applied);
    expect(next.hash).not.toBe(current.hash);
    expect(JSON.parse(alpha.writes.at(-1)!.body)).toMatchObject({ base_hash: current.hash, comment: "more web" });
    const put = await call("PUT", url, token, { body: { content: "name: shop\n", base_hash: next.hash } });
    expect(put.status).toBe(200);
    expect((await call("PUT", url, token, { body: { content: "name: shop\n", base_hash: current.hash } })).status).toBe(409);
    expect((await call("PUT", url, token, { body: { content: "name: shop\n", base_hash: 7 } })).status).toBe(400);
  });

  it("never echoes a secret's value, in any response of any endpoint, in the audit log or to the agent's reads", async () => {
    const value = "hunter2-SECRET-VALUE-9f3a";
    const { token } = mint({ name: "keeper", scope: "config" });
    const put = await call("PUT", `servers/${alphaId}/secrets`, token, { body: { scope: "project:shop", set: { API_KEY: value } } });
    expect(put.status).toBe(200);
    const putText = await put.text();
    expect(putText).not.toContain(value);
    expect(JSON.parse(putText)).toMatchObject({ changed: ["API_KEY"] });
    expect(alpha.state.secrets["project:shop" as "shop"].map((s) => s.name)).toContain("API_KEY");

    const texts: string[] = [];
    for (const r of SERVER_ROUTES.filter((x) => x.method === "GET")) {
      const p = fill(r.pattern, alphaId) + (r.pattern.endsWith("/secrets") ? "?scope=project:shop" : "");
      texts.push(await (await get(p, token)).text());
    }
    for (const p of ["servers", `servers/${alphaId}`, "projects", "deployments", "audit?limit=200"]) texts.push(await (await get(p, token)).text());
    expect(texts.length).toBeGreaterThan(30);
    for (const text of texts) expect(text).not.toContain(value);
    expect(texts.some((t) => t.includes("API_KEY"))).toBe(true);
    expect(JSON.stringify(store.recentAudit(500))).not.toContain(value);
    const line = store.recentAudit(500).find((e) => e.event === "secrets_set")!;
    expect(line.detail).toContain("API_KEY");

    // A refusal does not carry it back either.
    const refused = await call("PUT", `servers/${alphaId}/secrets`, token, { body: { scope: "bad scope", set: { API_KEY: value } } });
    expect(refused.status).toBe(400);
    expect(await refused.text()).not.toContain(value);
    expect(JSON.stringify(store.recentAudit(500))).not.toContain(value);
  });

  it("brings the builder's copy of a project's file along (build.on), and says so when it already differed", async () => {
    const builder = await FakeAgent.start({ name: "builder" });
    const builderId = servers.createServer({ name: "builder", url: builder.url, token: builder.token, deploySecret: builder.deploySecret });
    const { refreshServer } = await import("@/lib/fleet-cache");
    const web = alpha.find("shop", "web");
    const same = { content: "name: shop\nservices:\n  web:\n    image: shop\n", version: 1 };
    alpha.state.configs.projects.shop = { ...same };
    builder.state.configs.projects.shop = { ...same };
    web.build_on = "builder";
    try {
      await refreshServer(alphaId, [{ kind: "all" }]);
      const { token } = mint({ scope: "config" });
      const url = `servers/${alphaId}/projects/shop/config`;
      const before = await json<{ hash: string }>(await get(url, token));
      const patched = await call("PATCH", url, token, { body: { ops: [{ op: "set", path: "services.web.image", value: "shop:2" }], base_hash: before.hash } });
      expect(patched.status).toBe(200);
      const written = await json<{ hash: string; content: string; issues: { code?: string }[] }>(patched);
      expect(written.issues.filter((i) => i.code === "copy_not_followed")).toEqual([]);
      expect(builder.state.configs.projects.shop.content).toBe(written.content);

      // The builder's copy changed meanwhile: it is left as it is, and the write says so.
      builder.state.configs.projects.shop = { content: `${written.content}# edited on the builder\n`, version: 9 };
      const again = await json<{ hash: string; issues: { code?: string; message: string }[] }>(
        await call("PATCH", url, token, { body: { ops: [{ op: "set", path: "services.web.image", value: "shop:3" }], base_hash: written.hash } }),
      );
      expect(again.issues.find((i) => i.code === "copy_not_followed")?.message).toBe(
        "builder also holds this project (build.on) and its copy was not changed: it already differed before this change. Make it the same, or a build there uses the old file.",
      );
      expect(builder.state.configs.projects.shop.content).toContain("# edited on the builder");
    } finally {
      delete web.build_on;
      servers.deleteServer(builderId);
      await builder.close();
    }
  });

  it("shows the result of a write in the dashboard's own view of the server at once", async () => {
    const { token } = mint({ scope: "deploy" });
    const created = await json<Deployment>(await call("POST", deployPath(alphaId), token, { body: { tag: "v12" } }));
    const list = await json<{ deployments: { id: string }[] }>(await get("deployments?limit=200", token));
    expect(list.deployments.map((d) => d.id)).toContain(created.id);
  });
});

describe("tokens", () => {
  it("has no route that creates, lists or revokes a token, and no token management is reachable with a token", async () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const entry of readdirSync(d)) {
        const full = path.join(d, entry);
        if (statSync(full).isDirectory()) walk(full);
        else files.push(path.relative(path.join(process.cwd(), "app/api/v1"), full));
      }
    };
    walk(path.join(process.cwd(), "app/api/v1"));
    expect(files).toEqual(["[...path]/route.ts"]);
    expect(SERVER_ROUTES.filter((r) => /token/i.test(r.pattern))).toEqual([]);
    const { token } = mint({ scope: "config" });
    for (const p of ["tokens", "api-tokens", "settings/api-tokens", `servers/${alphaId}/tokens`]) {
      for (const method of ["GET", "POST", "DELETE"]) expect((await call(method, p, token)).status, `${method} ${p}`).toBe(404);
    }
  });
});
