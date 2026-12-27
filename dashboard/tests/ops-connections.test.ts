import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Agent } from "undici";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ConnectionView } from "@/contract/types";
import { AgentClient } from "@/lib/agent";
import { sqliteConnectionStore, type ConnectionStore } from "@/lib/connections-store";
import { openDatabase } from "@/lib/db";
import type { OpAuditEntry, OpScope } from "@/lib/ops/context";
import {
  assignConnection,
  createConnection,
  deleteConnection,
  pushConnection,
  rotateConnection,
  testConnection,
  unassignConnection,
  updateConnection,
  type LibraryContext,
} from "@/lib/ops/connections";
import { CONNECTION_TYPES } from "./connection-types";
import { FakeAgent } from "./fake-agent";

const pool = new Agent();
const dir = mkdtempSync(path.join(tmpdir(), "keelson-ops-connections-"));
let one: FakeAgent;
let two: FakeAgent;
let store: ConnectionStore;
let audits: OpAuditEntry[];

beforeAll(async () => {
  one = await FakeAgent.start({ name: "vps-1" });
  two = await FakeAgent.start({ name: "vps-2" });
});
afterAll(async () => {
  await pool.close();
  await one.close();
  await two.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  store = sqliteConnectionStore(openDatabase(path.join(dir, `${Math.random()}.db`)));
  for (const f of [one, two]) {
    f.state.connections = [];
    f.requests.length = 0;
    f.setDown(false);
  }
});
afterEach(() => {
  one.setDown(false);
  two.setDown(false);
});

function ctx(over: { scope?: OpScope; fetch?: typeof fetch } = {}): LibraryContext {
  audits = [];
  return {
    store,
    types: CONNECTION_TYPES,
    servers: [
      { id: "s1", name: "vps-1", agent: new AgentClient(one.connection(), pool) },
      { id: "s2", name: "vps-2", agent: new AgentClient(two.connection(), pool) },
    ],
    actor: "dashboard",
    scope: over.scope ?? "config",
    audit: (e) => audits.push(e),
    ...(over.fetch ? { fetch: over.fetch } : {}),
  };
}

const writesOf = (f: FakeAgent) => f.writes.map((w) => ({ method: w.method, path: w.path, body: w.body === "" ? undefined : (JSON.parse(w.body) as Record<string, unknown>) }));
const bot = { type: "telegram", name: "ops", fields: { chat_id: "42" }, secrets: { token: "123456:TOP-SECRET" } };

/** A view as the agent reports a connection: named "<type>/<name>". */
const held = (over: Partial<ConnectionView> = {}): ConnectionView => ({ name: "telegram/ops", type: "telegram", defined: true, fields: { chat_id: "42" }, secrets_set: ["token"], missing: [], fingerprint: "fp", used_by: [], ...over });

describe("create", () => {
  it("stores the connection with its secret encrypted and writes nothing to a server when none is chosen", async () => {
    const r = await createConnection(ctx(), bot);
    expect(r).toMatchObject({ ok: true, value: { connection: { type: "telegram", name: "ops", secretNames: ["token"], assigned: [] }, servers: [] } });
    expect(store.secrets("telegram", "ops")).toEqual({ token: "123456:TOP-SECRET" });
    expect(one.writes).toEqual([]);
    expect(audits).toEqual([{ event: "connection_create", detail: "telegram/ops", actor: "dashboard" }]);
  });

  it("assigns to the chosen servers: the plain block into the file, then the secrets, signed", async () => {
    const r = await createConnection(ctx(), { ...bot, servers: ["s1", "s2"] });
    expect(r).toMatchObject({ ok: true, value: { connection: { assigned: ["s1", "s2"] }, servers: [{ serverId: "s1", ok: true }, { serverId: "s2", ok: true }] } });
    const writes = writesOf(one);
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual(["PATCH /v2/server/config", "PUT /v2/connections/telegram/ops"]);
    expect(writes[0].body).toMatchObject({ ops: [{ op: "set", path: ["connections", "telegram/ops"], value: { type: "telegram", chat_id: "42" } }], comment: "Keelson dashboard: telegram/ops" });
    expect(typeof writes[0].body?.base_hash).toBe("string");
    expect(writes[1].body).toEqual({ secrets: { token: "123456:TOP-SECRET" } });
    expect(writesOf(two)).toHaveLength(2);
    // The secret is in the one request that carries it and nowhere else: not in the file's patch, not in the audit.
    expect(JSON.stringify(writes[0])).not.toContain("TOP-SECRET");
    expect(JSON.stringify(audits)).not.toContain("TOP-SECRET");
    expect(audits[0].detail).toBe("telegram/ops (pushed to vps-1, vps-2)");
  });

  it("keeps the connection and says which server failed when one does not answer", async () => {
    two.setDown(true);
    const r = await createConnection(ctx(), { ...bot, servers: ["s1", "s2"] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.servers.map((o) => [o.serverName, o.ok])).toEqual([["vps-1", true], ["vps-2", false]]);
    expect(r.value.servers[1].message).toMatch(/not available/);
    expect(r.value.connection.assigned).toEqual(["s1", "s2"]);
    expect(audits[0]).toMatchObject({ event: "connection_create", detail: "telegram/ops (pushed to vps-1; failed on vps-2)" });
  });

  it("refuses an invalid input before touching anything, all the problems at once, and audits the attempt", async () => {
    const r = await createConnection(ctx(), { type: "telegram", name: "Ops", fields: {}, secrets: {}, servers: ["s1"] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatchObject({ code: "invalid", status: 400 });
    expect(r.error.issues.map((i) => i.path).sort()).toEqual(["chat_id", "name", "token"]);
    expect(store.list()).toEqual([]);
    expect(one.writes).toEqual([]);
    expect(audits[0].event).toBe("connection_create_failed");
  });

  it("refuses an unknown type, an unknown server and a duplicate", async () => {
    expect(await createConnection(ctx(), { type: "nope", name: "x" })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await createConnection(ctx(), { ...bot, servers: ["s9"] })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(store.list()).toEqual([]);
    await createConnection(ctx(), bot);
    expect(await createConnection(ctx(), bot)).toMatchObject({ ok: false, error: { code: "conflict", status: 409 } });
  });

  it("never sends a dashboard connection (GitHub, Cloudflare) to a server", async () => {
    const r = await createConnection(ctx(), { type: "github", name: "me", fields: { account: "me" }, secrets: { token: "ghp_x" }, servers: ["s1"] });
    expect(r).toMatchObject({ ok: false, error: { code: "invalid" } });
    const local = await createConnection(ctx(), { type: "github", name: "me", fields: { account: "me" }, secrets: { token: "ghp_x" } });
    expect(local).toMatchObject({ ok: true, value: { connection: { scope: "dashboard" } } });
    expect(one.writes).toEqual([]);
  });

  it("takes a variables connection: plain values in the block, secret names as keys", async () => {
    await createConnection(ctx(), { type: "variables", name: "shared", fields: { REGION: "eu" }, secrets: { API_KEY: "k" }, servers: ["s1"] });
    expect(writesOf(one)[0].body).toMatchObject({ ops: [{ value: { type: "variables", keys: ["API_KEY"], values: { REGION: "eu" } } }] });
    expect(writesOf(one)[1].body).toEqual({ secrets: { API_KEY: "k" } });
  });

  it("refuses a credential that may only read", async () => {
    const r = await createConnection(ctx({ scope: "deploy" }), bot);
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(store.list()).toEqual([]);
    expect(audits[0].event).toBe("connection_create_failed");
  });
});

describe("update and rotate", () => {
  beforeEach(async () => {
    await createConnection(ctx(), { ...bot, servers: ["s1", "s2"] });
    one.requests.length = 0;
    two.requests.length = 0;
  });

  it("rewrites the block on every assigned server when a plain field changes", async () => {
    const r = await updateConnection(ctx(), { type: "telegram", name: "ops", fields: { chat_id: "99", api_url: "https://tg.example.com" } });
    expect(r).toMatchObject({ ok: true, value: { connection: { fields: { chat_id: "99", api_url: "https://tg.example.com" } } } });
    for (const f of [one, two]) expect(writesOf(f)[0].body).toMatchObject({ ops: [{ value: { type: "telegram", chat_id: "99", api_url: "https://tg.example.com" } }] });
    expect(audits[0]).toMatchObject({ event: "connection_update", detail: "telegram/ops (pushed to vps-1, vps-2)" });
  });

  it("refuses a plain field that is wrong", async () => {
    expect(await updateConnection(ctx(), { type: "telegram", name: "ops", fields: { chat_id: "1", api_url: "nope" } })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(store.get("telegram", "ops")?.fields).toEqual({ chat_id: "42" });
  });

  it("pushes a rotated secret to all the assigned servers and audits the field, not the value", async () => {
    const r = await rotateConnection(ctx(), { type: "telegram", name: "ops", secrets: { token: "999:NEW-SECRET" } });
    expect(r.ok).toBe(true);
    expect(store.secrets("telegram", "ops")).toEqual({ token: "999:NEW-SECRET" });
    for (const f of [one, two]) {
      const put = writesOf(f).find((w) => w.method === "PUT");
      expect(put?.body).toEqual({ secrets: { token: "999:NEW-SECRET" } });
    }
    expect(audits[0]).toEqual({ event: "connection_rotate", detail: "telegram/ops token (pushed to vps-1, vps-2)", actor: "dashboard" });
    expect(JSON.stringify(audits)).not.toContain("NEW-SECRET");
  });

  it("replaces one secret field and keeps the others, but pushes them all", async () => {
    await createConnection(ctx(), { type: "smtp", name: "mail", fields: { host: "h" }, secrets: { password: "p" }, servers: ["s1"] });
    await rotateConnection(ctx(), { type: "smtp", name: "mail", secrets: { password: "q" } });
    expect(store.secrets("smtp", "mail")).toEqual({ password: "q" });
  });

  it("refuses an empty rotation and a rotation of a field the type does not have", async () => {
    expect(await rotateConnection(ctx(), { type: "telegram", name: "ops", secrets: {} })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await rotateConnection(ctx(), { type: "telegram", name: "ops", secrets: { chat_id: "1" } })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await rotateConnection(ctx(), { type: "telegram", name: "none", secrets: { token: "x" } })).toMatchObject({ ok: false, error: { code: "not_found", status: 404 } });
  });

  it("pushes again to every assigned server on request, which is how a server that was out of date catches up", async () => {
    one.requests.length = 0;
    const r = await pushConnection(ctx(), { type: "telegram", name: "ops" });
    expect(r).toMatchObject({ ok: true, value: { servers: [{ ok: true }, { ok: true }] } });
    expect(writesOf(one).map((w) => w.method)).toEqual(["PATCH", "PUT"]);
  });
});

describe("assign and unassign", () => {
  it("assigns to more servers and keeps the ones it was on", async () => {
    await createConnection(ctx(), { ...bot, servers: ["s1"] });
    const r = await assignConnection(ctx(), { type: "telegram", name: "ops", servers: ["s2"] });
    expect(r).toMatchObject({ ok: true, value: { connection: { assigned: ["s1", "s2"] }, servers: [{ serverId: "s2", ok: true }] } });
    expect(writesOf(two)).toHaveLength(2);
  });

  it("refuses to assign nowhere", async () => {
    await createConnection(ctx(), bot);
    expect(await assignConnection(ctx(), { type: "telegram", name: "ops", servers: [] })).toMatchObject({ ok: false, error: { code: "invalid" } });
  });

  it("takes it off a server: the secrets are deleted, then the block", async () => {
    await createConnection(ctx(), { ...bot, servers: ["s1", "s2"] });
    one.state.connections = [held()];
    one.requests.length = 0;
    const r = await unassignConnection(ctx(), { type: "telegram", name: "ops", servers: ["s1"] });
    expect(r).toMatchObject({ ok: true, value: { connection: { assigned: ["s2"] }, servers: [{ serverId: "s1", action: "remove", ok: true }] } });
    expect(writesOf(one).map((w) => `${w.method} ${w.path}`)).toEqual(["DELETE /v2/connections/telegram/ops", "PATCH /v2/server/config"]);
    expect(writesOf(one)[1].body).toMatchObject({ ops: [{ op: "delete", path: ["connections", "telegram/ops"] }] });
    expect(audits[0].event).toBe("connection_unassign");
  });

  it("is refused, touching nothing, while a service or a channel on that server uses it", async () => {
    await createConnection(ctx(), { ...bot, servers: ["s1", "s2"] });
    one.state.connections = [held({ used_by: [{ project: "shop", service: "web", env: "production" }, { project: "", service: "", env: "" }] })];
    one.requests.length = 0;
    two.requests.length = 0;
    const r = await unassignConnection(ctx(), { type: "telegram", name: "ops", servers: ["s1", "s2"] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatchObject({ code: "conflict", status: 409 });
    expect(r.error.message).toContain("shop/web@production (vps-1)");
    expect(r.error.message).toContain("server vps-1");
    expect(r.error.issues).toHaveLength(2);
    expect(one.writes).toEqual([]);
    expect(two.writes).toEqual([]);
    expect(store.get("telegram", "ops")?.assigned).toEqual(["s1", "s2"]);
    expect(audits[0].event).toBe("connection_unassign_failed");
  });

  it("does not guess when a server does not answer: refused unless the operator says to forget it", async () => {
    await createConnection(ctx(), { ...bot, servers: ["s1", "s2"] });
    two.setDown(true);
    const refused = await unassignConnection(ctx(), { type: "telegram", name: "ops", servers: ["s2"] });
    expect(refused).toMatchObject({ ok: false, error: { code: "unreachable" } });
    expect(store.get("telegram", "ops")?.assigned).toEqual(["s1", "s2"]);
    const forgotten = await unassignConnection(ctx(), { type: "telegram", name: "ops", servers: ["s2"], forgetUnreachable: true });
    expect(forgotten).toMatchObject({ ok: true, value: { connection: { assigned: ["s1"] } } });
  });
});

describe("delete", () => {
  it("is refused while anything uses it, with the list of users", async () => {
    await createConnection(ctx(), { ...bot, servers: ["s1"] });
    one.state.connections = [held({ used_by: [{ project: "shop", service: "web", env: "staging" }] })];
    const r = await deleteConnection(ctx(), { type: "telegram", name: "ops" });
    expect(r).toMatchObject({ ok: false, error: { code: "conflict", issues: [{ path: "shop/web@staging" }] } });
    expect(store.get("telegram", "ops")).toBeDefined();
    expect(audits[0].event).toBe("connection_delete_failed");
  });

  it("removes it from every server and from the library when nothing uses it", async () => {
    await createConnection(ctx(), { ...bot, servers: ["s1", "s2"] });
    one.state.connections = [held()];
    one.requests.length = 0;
    two.requests.length = 0;
    const r = await deleteConnection(ctx(), { type: "telegram", name: "ops" });
    expect(r).toMatchObject({ ok: true, value: { servers: [{ ok: true }, { ok: true }] } });
    expect(store.get("telegram", "ops")).toBeUndefined();
    expect(writesOf(one).map((w) => w.method)).toEqual(["DELETE", "PATCH"]);
    expect(writesOf(two).map((w) => w.method)).toEqual(["DELETE"]);
    expect(audits[0]).toMatchObject({ event: "connection_delete", detail: "telegram/ops (removed from vps-1, vps-2)" });
  });

  it("deletes a connection that was never assigned, and a dashboard one", async () => {
    await createConnection(ctx(), bot);
    expect(await deleteConnection(ctx(), { type: "telegram", name: "ops" })).toMatchObject({ ok: true });
    await createConnection(ctx(), { type: "cloudflare", name: "dns", fields: {}, secrets: { token: "t" } });
    expect(await deleteConnection(ctx(), { type: "cloudflare", name: "dns" })).toMatchObject({ ok: true });
    expect(store.list()).toEqual([]);
    expect(one.writes).toEqual([]);
  });

  it("is refused while a server cannot be asked what uses it, and goes through once it answers", async () => {
    await createConnection(ctx(), { ...bot, servers: ["s1"] });
    one.state.connections = [held()];
    one.setDown(true);
    // What uses the connection there cannot be checked: refused as unreachable, nothing deleted.
    expect(await deleteConnection(ctx(), { type: "telegram", name: "ops" })).toMatchObject({ ok: false, error: { code: "unreachable" } });
    expect(store.get("telegram", "ops")?.assigned).toEqual(["s1"]);
    one.setDown(false);
    const forgotten = await deleteConnection(ctx(), { type: "telegram", name: "ops" });
    expect(forgotten.ok).toBe(true);
  });

  it("answers not found for a connection that is not in the library", async () => {
    expect(await deleteConnection(ctx(), { type: "telegram", name: "none" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("test", () => {
  const answer = (status: number, body: unknown = {}): typeof fetch => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

  it("has a Telegram bot write to its chat and records the result", async () => {
    await createConnection(ctx(), bot);
    const seen: { url: string; body: unknown }[] = [];
    const fetcher = (async (url: string | URL | Request, init: RequestInit) => {
      seen.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    }) as typeof fetch;
    const r = await testConnection(ctx({ fetch: fetcher }), { type: "telegram", name: "ops" });
    expect(r).toMatchObject({ ok: true, value: { ok: true, detail: "The bot sent the test message." } });
    expect(seen).toEqual([{ url: "https://api.telegram.org/bot123456:TOP-SECRET/sendMessage", body: { chat_id: "42", text: expect.stringContaining("Test") as string } }]);
    expect(store.get("telegram", "ops")?.lastTest).toMatchObject({ ok: true });
    expect(audits).toEqual([{ event: "connection_test", detail: "telegram/ops passed", actor: "dashboard" }]);
  });

  it("uses the api_url of the connection when it has one", async () => {
    await createConnection(ctx(), { ...bot, fields: { chat_id: "1", api_url: "https://tg.example.com/" } });
    const seen: string[] = [];
    await testConnection(ctx({ fetch: (async (u: string) => (seen.push(String(u)), new Response("{\"ok\":true}"))) as unknown as typeof fetch }), { type: "telegram", name: "ops" });
    expect(seen[0]).toBe("https://tg.example.com/bot123456:TOP-SECRET/sendMessage");
  });

  it("classifies a refusal, an unexpected answer, a timeout and an unreachable bot, and never repeats the token", async () => {
    await createConnection(ctx(), bot);
    const cases: [typeof fetch, string][] = [
      [answer(401), "rejected"],
      [answer(400, { ok: false, description: "chat not found" }), "rejected"],
      [answer(429), "other"],
      [answer(500), "other"],
      [(async () => { throw new DOMException("t", "TimeoutError"); }) as typeof fetch, "timeout"],
      [(async () => { throw new TypeError("fetch failed https://api.telegram.org/bot123456:TOP-SECRET/getMe"); }) as typeof fetch, "refused"],
    ];
    for (const [fetcher, reason] of cases) {
      const r = await testConnection(ctx({ fetch: fetcher }), { type: "telegram", name: "ops" });
      expect(r).toMatchObject({ ok: true, value: { ok: false, reason } });
      expect(JSON.stringify(r)).not.toContain("TOP-SECRET");
      expect(JSON.stringify(audits)).not.toContain("TOP-SECRET");
      expect(audits[0].event).toBe("connection_test_failed");
    }
    expect(store.get("telegram", "ops")?.lastTest).toMatchObject({ ok: false, reason: "refused" });
  });

  it("posts a signed test event to a webhook", async () => {
    await createConnection(ctx(), { type: "webhook", name: "hook", fields: { url: "https://hooks.example.com/x" }, secrets: { secret: "s3cret" } });
    let sent: { url: string; init: RequestInit } | undefined;
    const fetcher = (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const r = await testConnection(ctx({ fetch: fetcher }), { type: "webhook", name: "hook" });
    expect(r).toMatchObject({ ok: true, value: { ok: true } });
    expect(sent?.url).toBe("https://hooks.example.com/x");
    const headers = sent?.init.headers as Record<string, string>;
    const body = String(sent?.init.body);
    expect(JSON.parse(body)).toMatchObject({ type: "test" });
    expect(headers["X-Keelson-Event"]).toBe("test");
    expect(headers["X-Keelson-Signature"]).toBe(`sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`);
  });

  it("sends an unsigned webhook event when there is no secret, and reports a refusal", async () => {
    await createConnection(ctx(), { type: "webhook", name: "open", fields: { url: "https://hooks.example.com/y" }, secrets: {} });
    let headers: Record<string, string> = {};
    const fetcher = (async (_u: string, init: RequestInit) => ((headers = init.headers as Record<string, string>), new Response(null, { status: 403 }))) as unknown as typeof fetch;
    const r = await testConnection(ctx({ fetch: fetcher }), { type: "webhook", name: "open" });
    expect(r).toMatchObject({ ok: true, value: { ok: false, reason: "rejected" } });
    expect(headers["X-Keelson-Signature"]).toBeUndefined();
  });

  it("posts a message to a Slack webhook and tells a refused address from a failing one, never quoting it", async () => {
    const url = "https://hooks.slack.com/services/T0/B0/SECRETPATH";
    await createConnection(ctx(), { type: "slack_webhook", name: "alerts", secrets: { url } });
    const seen: string[] = [];
    const sent = await testConnection(ctx({ fetch: (async (u: string, init: RequestInit) => (seen.push(u, String(init.body)), new Response("ok"))) as unknown as typeof fetch }), { type: "slack_webhook", name: "alerts" });
    expect(sent).toMatchObject({ ok: true, value: { ok: true, detail: "Slack took the test message." } });
    expect(seen[0]).toBe(url);
    expect(JSON.parse(seen[1])).toEqual({ text: expect.stringContaining("Test") as string });
    for (const [fetcher, reason] of [
      [answer(404), "rejected"],
      [answer(410), "rejected"],
      [answer(503), "other"],
      [(async () => { throw new TypeError(`fetch failed ${url}`); }) as typeof fetch, "refused"],
    ] as const) {
      const r = await testConnection(ctx({ fetch: fetcher }), { type: "slack_webhook", name: "alerts" });
      expect(r).toMatchObject({ ok: true, value: { ok: false, reason } });
      expect(JSON.stringify([r, audits])).not.toContain("SECRETPATH");
    }
  });

  it("refuses a Slack webhook that is not an address, without repeating it", async () => {
    const r = await createConnection(ctx(), { type: "slack_webhook", name: "bad", secrets: { url: "hooks.slack.com/SECRETPATH" } });
    expect(r).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(JSON.stringify([r, audits])).not.toContain("SECRETPATH");
  });

  const mail = { type: "smtp", name: "alerts", fields: { host: "smtp.example.com", to: "ops@example.com" }, secrets: { password: "MAIL-PASSWORD" } };
  const probes = (f: FakeAgent) => f.writes.filter((w) => w.path.endsWith("/smtp/alerts/test"));
  const noFetch = (async () => {
    throw new Error("mail is the agent's to send");
  }) as typeof fetch;

  it("has a server that holds an smtp connection send the test mail", async () => {
    await createConnection(ctx(), { ...mail, servers: ["s2"] });
    one.requests.length = two.requests.length = 0;
    const r = await testConnection(ctx({ fetch: noFetch }), { type: "smtp", name: "alerts" });
    expect(r).toMatchObject({ ok: true, value: { ok: true, detail: "vps-2 sent the test message." } });
    expect(probes(one)).toHaveLength(0);
    expect(probes(two)).toHaveLength(1);
    expect(store.get("smtp", "alerts")?.lastTest).toMatchObject({ ok: true });
  });

  it("says why no mail test can run, and records nothing", async () => {
    await createConnection(ctx(), mail);
    expect(await testConnection(ctx(), { type: "smtp", name: "alerts" })).toMatchObject({ ok: true, value: { ok: false, reason: "unsupported", detail: expect.stringContaining("Assign it to a server") as string } });
    await createConnection(ctx(), { ...mail, name: "services", fields: { host: "smtp.example.com" }, servers: ["s1"] });
    expect(await testConnection(ctx(), { type: "smtp", name: "services" })).toMatchObject({ ok: true, value: { reason: "unsupported", detail: expect.stringContaining("recipient") as string } });
    await assignConnection(ctx(), { type: "smtp", name: "alerts", servers: ["s1"] });
    one.setDown(true);
    expect(await testConnection(ctx(), { type: "smtp", name: "alerts" })).toMatchObject({ ok: true, value: { reason: "unsupported", detail: expect.stringContaining("vps-1 could not run the test") as string } });
    expect(store.get("smtp", "alerts")?.lastTest).toBeUndefined();
  });

  it("has a server that holds a bucket try it, and says which field to look at", async () => {
    const bucket = { type: "s3", name: "backups", fields: { bucket: "x", region: "auto", access_key_id: "a" }, secrets: { secret_access_key: "BUCKET-SECRET" } };
    await createConnection(ctx(), { ...bucket, name: "nowhere" });
    expect(await testConnection(ctx(), { type: "s3", name: "nowhere" })).toMatchObject({ ok: true, value: { reason: "unsupported", detail: expect.stringContaining("Assign it to a server") as string } });
    await createConnection(ctx(), { ...bucket, servers: ["s1"] });
    expect(await testConnection(ctx({ fetch: noFetch }), { type: "s3", name: "backups" })).toMatchObject({ ok: true, value: { ok: true, detail: "vps-1 wrote, read and deleted a test file." } });
    one.state.connectionTest = { ok: false, reason: "missing" };
    const r = await testConnection(ctx(), { type: "s3", name: "backups" });
    expect(r).toMatchObject({ ok: true, value: { ok: false, reason: "missing", detail: "The test failed: there is no bucket of this name at this endpoint." } });
    expect(store.get("s3", "backups")?.lastTest).toMatchObject({ ok: false, reason: "missing" });
    expect(JSON.stringify([r, audits])).not.toContain("BUCKET-SECRET");
  });

  it("says the test is not available for the other types, without calling anything or recording a result", async () => {
    await createConnection(ctx(), { type: "registry", name: "b", fields: { host: "x", username: "a" }, secrets: { password: "s" } });
    const fetcher = (async () => {
      throw new Error("must not be called");
    }) as typeof fetch;
    const r = await testConnection(ctx({ fetch: fetcher }), { type: "registry", name: "b" });
    expect(r).toMatchObject({ ok: true, value: { ok: false, reason: "unsupported", detail: "Test not available for registry connections." } });
    expect(store.get("registry", "b")?.lastTest).toBeUndefined();
    expect(audits[0].event).toBe("connection_test");
  });

  it("answers not found for a connection that is not in the library", async () => {
    expect(await testConnection(ctx(), { type: "telegram", name: "none" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(audits[0].event).toBe("connection_test_failed");
  });
});
