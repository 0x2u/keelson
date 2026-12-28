import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { account } from "./fake-account";
import { FakeAgent } from "./fake-agent";

let fake: FakeAgent;
let signedIn = true;
let held: { projects?: string[] | null } = {};
let creds: Record<string, unknown> | null = null;
vi.mock("@/lib/session", () => ({ sessionAccount: async () => (signedIn ? account(held) : null), sessionSignal: async (signal: AbortSignal) => signal }));
vi.mock("@/lib/servers", () => ({ getCredentials: () => creds }));

const { proxyAgentStream } = await import("@/lib/stream-proxy");

beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(() => fake.close());
beforeEach(() => {
  signedIn = true;
  held = {};
  creds = { ...fake.connection(), id: "s-proxy", name: "vps-1", transport: "direct", updatedAt: 1 };
});

const request = (url: string, headers: Record<string, string> = {}, signal?: AbortSignal) => new Request(`http://dashboard${url}`, { headers, signal });

async function firstFrames(res: Response, count: number): Promise<string> {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  let text = "";
  while (text.split("\n\n").length <= count) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  await reader.cancel();
  return text;
}

describe("the stream the browser follows", () => {
  it("is refused to a browser with no session, and for a server that is not registered", async () => {
    signedIn = false;
    expect((await proxyAgentStream(request("/x"), "s1", "GET /v2/events", {})).status).toBe(401);
    signedIn = true;
    creds = null;
    expect((await proxyAgentStream(request("/x"), "s1", "GET /v2/events", {})).status).toBe(404);
  });

  it("relays the agent's frames, resuming after the Last-Event-ID the browser sends", async () => {
    const a = fake.emit("proxy.drift", {}, { in_sync: true });
    const b = fake.emit("proxy.drift", {}, { in_sync: false });
    const abort = new AbortController();
    const res = await proxyAgentStream(request("/api/servers/s1/events", { "Last-Event-ID": String(a.seq) }, abort.signal), "s1", "GET /v2/events", {});
    expect(res.headers.get("Content-Type")).toBe("text/event-stream");
    const text = await firstFrames(res, 1);
    expect(text).toContain(`id: ${b.seq}`);
    expect(text).not.toContain(`id: ${a.seq}\n`);
    expect(fake.requests.at(-1)?.headers["last-event-id"]).toBe(String(a.seq));
    abort.abort();
  });

  it("passes on only the query parameters the stream allows", async () => {
    const res = await proxyAgentStream(request("/x?tail=50&token=evil&since=1h&replica=web-2&show=all"), "s1", "GET /v2/services/{ref}/logs", { params: { ref: "shop/web@production" } });
    await res.body?.cancel();
    expect(fake.requests.at(-1)?.uri).toBe("/v2/services/shop%2Fweb%40production/logs?replica=web-2&show=all&since=1h&tail=50");
  });

  it("gives an account held to some projects the streams of those, and answers for the rest as if it did not exist", async () => {
    const id = fake.find("shop", "web").last_deployment!.id;
    held = { projects: ["shop"] };
    for (const ask of [
      () => proxyAgentStream(request("/x"), "s1", "GET /v2/services/{ref}/logs", { params: { ref: "shop/web@production" } }),
      () => proxyAgentStream(request("/x"), "s1", "GET /v2/deployments/{id}/events", { params: { id } }),
    ]) {
      const res = await ask();
      expect(res.status).toBe(200);
      await res.body?.cancel();
    }
    // The events of the whole server are about every project.
    expect((await proxyAgentStream(request("/x"), "s1", "GET /v2/events", {})).status).toBe(404);
    held = { projects: ["blog"] };
    fake.requests.length = 0;
    expect((await proxyAgentStream(request("/x"), "s1", "GET /v2/services/{ref}/logs", { params: { ref: "shop/web@production" } })).status).toBe(404);
    expect((await proxyAgentStream(request("/x"), "s1", "GET /v2/deployments/{id}/events", { params: { id } })).status).toBe(404);
    expect(fake.requests.some((r) => /logs|events/.test(r.uri))).toBe(false);
  });

  it("keeps a client mistake's meaning and calls any other failure a bad gateway", async () => {
    const missing = await proxyAgentStream(request("/x"), "s1", "GET /v2/deployments/{id}/events", { params: { id: "d-1" } });
    expect(missing.status).toBe(200);
    await missing.body?.cancel();
    expect((await proxyAgentStream(request("/x"), "s1", "GET /v2/services/{ref}/logs", { params: { ref: "shop/no@production" } })).status).toBe(404);
    fake.setDown(true);
    const down = await proxyAgentStream(request("/x"), "s1", "GET /v2/events", {});
    fake.setDown(false);
    expect(down.status).toBe(502);
    expect(await down.json()).toEqual({ error: "the agent is not available" });
  });
});
