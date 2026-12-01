import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { Agent } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AgentClient, all, pages, type AgentConnection } from "@/lib/agent";
import { AgentError, EtagCache, isChanged, isInvalid, isNotFound, isUnreachable, refKey } from "@/lib/agent-core";
import { sign } from "@/lib/sign";
import { FakeAgent } from "./fake-agent";

let fake: FakeAgent;
const pool = new Agent();

beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(async () => {
  await pool.close();
  await fake.close();
});
afterEach(() => {
  fake.requests.length = 0;
});

function client(over: Partial<AgentConnection> = {}, actor?: string, cache?: EtagCache): AgentClient {
  return new AgentClient({ ...fake.connection(), ...over }, pool, actor, cache);
}

/** A localhost URL that nothing listens on. */
async function closedUrl(): Promise<string> {
  const s = createTcpServer();
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

describe("reads", () => {
  it("send the bearer token and the query in a stable order, and return the typed answer", async () => {
    const page = await client().get("GET /v2/deployments", { query: { status: "succeeded", limit: 10 } });
    expect(page.items.map((d) => d.id)).toEqual(["d-1"]);
    expect(fake.requests[0].uri).toBe("/v2/deployments?limit=10&status=succeeded");
    expect(fake.requests[0].headers.authorization).toBe(`Bearer ${fake.token}`);
    expect(fake.requests[0].headers["x-keelson-signature"]).toBeUndefined();
  });

  it("fill and escape the path parameters, a service reference as one segment", async () => {
    const svc = await client().get("GET /v2/services/{ref}", { params: { ref: refKey({ project: "shop", service: "web", env: "production" }) } });
    expect(svc).toMatchObject({ service: "web", version: "v2" });
    expect(fake.requests[0].uri).toBe("/v2/services/shop%2Fweb%40production");
    const err = await client().get("GET /v2/projects/{project}", { params: { project: "../etc" } }).catch((e: unknown) => e);
    expect(fake.requests[1].uri).toBe("/v2/projects/..%2Fetc");
    expect(isNotFound(err)).toBe(true);
  });

  it("ask If-None-Match for what they hold, and a 304 returns the answer kept without a body", async () => {
    const c = client({}, "dashboard", new EtagCache());
    const first = await c.get("GET /v2/info", {});
    const second = await c.get("GET /v2/info", {});
    expect(second).toEqual(first);
    expect(fake.requests.map((r) => r.status)).toEqual([200, 304]);
    expect(fake.requests[1].headers["if-none-match"]).toBeDefined();
    await c.get("GET /v2/info", { fresh: true });
    expect(fake.requests[2].headers["if-none-match"]).toBeUndefined();
  });

  it("follow the cursor of a list, by page or all at once, bounded", async () => {
    const c = client();
    const names: string[] = [];
    for await (const d of pages(c, "GET /v2/deployments", { query: { limit: 1 } })) names.push(d.id);
    expect(names).toEqual(["d-1", "d-2"]);
    expect((await all(c, "GET /v2/deployments", { query: { limit: 1 } })).map((d) => d.id)).toEqual(["d-1", "d-2"]);
    expect(await all(c, "GET /v2/deployments", { query: { limit: 1 } }, 1)).toHaveLength(1);
  });
});

describe("writes", () => {
  it("are signed with the deploy secret over the exact request, carry the actor and an idempotency key, and never the bearer token", async () => {
    const d = await client({}, "token:ci").send("POST /v2/services/{ref}/deployments", { params: { ref: "shop/worker@production" }, body: { tag: "v9" } });
    expect(d).toMatchObject({ project: "shop", service: "worker", version: "v9", status: "succeeded", actor: "token:ci" });
    const r = fake.requests[0];
    expect(r.body).toBe('{"tag":"v9"}');
    expect(r.headers.authorization).toBeUndefined();
    expect(r.headers["x-keelson-actor"]).toBe("token:ci");
    expect(r.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    const ts = Number(r.headers["x-keelson-timestamp"]);
    expect(Math.abs(Date.now() / 1000 - ts)).toBeLessThan(5);
    expect(r.headers["x-keelson-signature"]).toBe(sign(fake.deploySecret, ts, String(r.headers["x-keelson-nonce"]), "POST", "/v2/services/shop%2Fworker%40production/deployments", r.body));
  });

  it("sign a body-less write over an empty body and the query in the signed address", async () => {
    await client().send("DELETE /v2/secrets", { query: { scope: "nothing" } });
    const r = fake.requests[0];
    expect(r.uri).toBe("/v2/secrets?scope=nothing");
    const ts = Number(r.headers["x-keelson-timestamp"]);
    expect(r.headers["x-keelson-signature"]).toBe(sign(fake.deploySecret, ts, String(r.headers["x-keelson-nonce"]), "DELETE", "/v2/secrets?scope=nothing", ""));
  });

  it("are refused without a deploy secret, before any request", async () => {
    await expect(client({ deploySecret: null }).send("POST /v2/services/{ref}/actions", { params: { ref: "shop/web@production" }, body: { action: "restart" } })).rejects.toThrow(/no deploy secret/);
    expect(fake.requests).toHaveLength(0);
  });

  it("are answered once when repeated with the same idempotency key: the second is the recorded answer", async () => {
    const key = "one-intended-action";
    const a = await client().send("POST /v2/services/{ref}/deployments", { params: { ref: "shop/worker@production" }, body: { tag: "v10" }, idempotencyKey: key });
    const b = await client().send("POST /v2/services/{ref}/deployments", { params: { ref: "shop/worker@production" }, body: { tag: "v10" }, idempotencyKey: key });
    expect(b).toEqual(a);
    expect(fake.requests.filter((r) => r.method === "POST")).toHaveLength(2);
    expect(fake.state.deployments.filter((d) => d.version === "v10")).toHaveLength(1);
  });

  it("are refused by the agent when the signature is wrong", async () => {
    const err = await client({ deploySecret: "wrong-secret" }).send("POST /v2/services/{ref}/actions", { params: { ref: "shop/web@production" }, body: { action: "restart" } }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 401, code: "unauthorized", message: "the signature does not match" });
    expect(String((err as Error).message)).not.toContain("wrong-secret");
  });
});

describe("failures", () => {
  it("carry the agent's code, issues and hash: a configuration changed under the editor", async () => {
    const current = await client().get("GET /v2/server/config", {});
    const err = await client().send("PUT /v2/server/config", { body: { content: "name: other\n", base_hash: "stale-hash" } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect(isChanged(err)).toBe(true);
    expect(err).toMatchObject({ status: 409, code: "changed", hash: current.hash });
  });

  it("carry the problems of a refused document, with the line", async () => {
    const err = await client().send("PUT /v2/projects/{project}/config", { params: { project: "shop" }, body: { content: "services:\n  web: INVALID\n" } }).catch((e: unknown) => e);
    expect(isInvalid(err)).toBe(true);
    expect((err as AgentError).issues).toEqual([{ severity: "error", path: "services.web", line: 2, message: "this value is not valid" }]);
  });

  it("say busy and conflict as the agent does", async () => {
    fake.autoFinish(false);
    const ref = "shop/worker@production";
    await client().send("POST /v2/services/{ref}/deployments", { params: { ref }, body: { tag: "slow" } });
    const busy = await client().send("POST /v2/services/{ref}/deployments", { params: { ref }, body: { tag: "again" } }).catch((e: unknown) => e);
    expect(busy).toMatchObject({ status: 409, code: "busy" });
    fake.autoFinish(true);
    const running = fake.state.deployments.find((d) => d.version === "slow");
    if (running) fake.state.deployments.splice(fake.state.deployments.indexOf(running), 1);
  });

  it("keep the status of an answer that is not an ErrorBody, with a generic message", async () => {
    const err = await client().get("GET /v2/connections/{type}/{name}/fingerprint", { params: { type: "x", name: "y" } }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 404, code: "not_found" });
  });

  it("explain an unreachable agent, and never carry the token", async () => {
    const err = await client({ url: await closedUrl(), token: "secret-token" }).get("GET /v2/info", {}).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 0, message: "cannot reach the agent: connection refused" });
    expect(isUnreachable(err)).toBe(true);
    expect((err as Error).message).not.toContain("secret-token");
  });

  it("keep the code of an agent that is reachable but not available", async () => {
    fake.setDown(true);
    try {
      await expect(client().get("GET /v2/info", {})).rejects.toMatchObject({ status: 503, code: "unavailable" });
    } finally {
      fake.setDown(false);
    }
  });
});

describe("the public health probe", () => {
  it("answers whether the agent is up, without credentials", async () => {
    expect(await client({ token: "" }).healthy()).toBe(true);
    expect(fake.requests[0].headers.authorization).toBeUndefined();
    expect(await client({ url: await closedUrl() }).healthy()).toBe(false);
  });
});

describe("event streams", () => {
  it("deliver parsed frames with their ids, and resume after the id given", async () => {
    const abort = new AbortController();
    const first = fake.emit("job.run", { project: "shop", service: "web", env: "production" }, { id: "r1" });
    const second = fake.emit("proxy.drift", {}, { in_sync: false });
    const frames = await client().events("GET /v2/events", { lastEventId: first.seq - 1, signal: abort.signal });
    const got: string[] = [];
    for await (const f of frames) {
      got.push(`${f.id}:${f.event}`);
      if (f.id === String(second.seq)) break;
    }
    abort.abort();
    expect(got).toEqual([`${first.seq}:job.run`, `${second.seq}:proxy.drift`]);
    expect(fake.requests.at(-1)?.headers["last-event-id"]).toBe(String(first.seq - 1));
  });

  it("tell a stream that cannot be opened by a rejection, not by an empty stream", async () => {
    await expect(client({ token: "wrong" }).events("GET /v2/events", {})).rejects.toMatchObject({ status: 401 });
  });

  it("replay a deployment's log from its first line, then end", async () => {
    const lines: string[] = [];
    for await (const f of await client().events("GET /v2/deployments/{id}/events", { params: { id: "d-1" } })) {
      if (f.event === "event") lines.push(f.data.message);
    }
    expect(lines).toEqual(["fetching the source", "image built", "serving v2"]);
  });
});
