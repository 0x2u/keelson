import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isStepUpError } from "@/lib/gate-core";
import type { ServerCredentials } from "@/lib/servers";
import { FakeAgent } from "./fake-agent";
import { resetStepUp, state } from "./fake-step-up";

let anonymous = false;
const audits: { event: string; detail?: string }[] = [];
const refreshed: { id: string; what: unknown }[] = [];
const servers = new Map<string, ServerCredentials>();
vi.mock("@/lib/session", () => ({
  requireSession: async () => {
    if (anonymous) throw new Error("NO_SESSION");
  },
  clientInfo: async () => ({ ip: "127.0.0.1" }),
}));
vi.mock("@/lib/step-up", async () => (await import("./fake-step-up")).fakeStepUp);
vi.mock("@/lib/auth/store", () => ({ audit: (event: string, detail?: string) => void audits.push({ event, detail }) }));
vi.mock("@/lib/servers", () => ({ getCredentials: (id: string) => servers.get(id) ?? null }));
vi.mock("@/lib/fleet-cache", () => ({ refreshServer: async (id: string, what: unknown) => void refreshed.push({ id, what }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { enableProxyAction, serverHasNoProxyAction } = await import("@/app/proxy-actions");

let fake: FakeAgent;
beforeAll(async () => {
  fake = await FakeAgent.start();
});
afterAll(() => fake.close());
beforeEach(() => {
  resetStepUp();
  anonymous = false;
  audits.length = 0;
  refreshed.length = 0;
  fake.requests.length = 0;
  Object.assign(fake.state.proxySetup, { supported: true, refusal: undefined, enabled: [], status: { configured: false, admin: "http://127.0.0.1:2019", answering: false, managed: false } });
  servers.set("s1", { ...fake.connection(), id: "s1", name: "server-a", transport: "direct", serves: true, canDeploy: true, publicIp: "203.0.113.7", updatedAt: 1 } as ServerCredentials);
});
afterEach(() => fake.setDown(false));

const posts = () => fake.writes.filter((w) => w.path === "/v2/server/proxy/enable");

describe("enableProxyAction", () => {
  it("asks the agent with a signed request, says where the DNS record points, audits it and has the pages read the new state", async () => {
    const r = await enableProxyAction("s1");
    expect(r).toMatchObject({ ok: true, dnsTarget: "203.0.113.7", result: { outcome: "enabled", managed: true, config_written: true, in_sync: true } });
    expect(posts()).toHaveLength(1);
    expect(posts()[0].headers["x-keelson-signature"]).toBeTruthy();
    expect(audits).toEqual([{ event: "proxy_enable_requested", detail: "server-a: enabled" }]);
    expect(refreshed).toEqual([{ id: "s1", what: [{ kind: "all" }] }]);
    expect(state.asked.map((a) => a.what)).toEqual(["enabling the proxy of server-a"]);
  });

  it("can be pressed again: the agent says it was already on, and the dashboard says so", async () => {
    await enableProxyAction("s1");
    const again = await enableProxyAction("s1");
    expect(again).toMatchObject({ ok: true, result: { outcome: "already_enabled", config_written: false } });
    expect(fake.state.proxySetup.enabled.map((e) => e.outcome)).toEqual(["enabled", "already_enabled"]);
  });

  it("gives the agent's own sentence and reason when it refuses, and audits nothing", async () => {
    const message = "Port 80 is already in use by the container web. Stop it (docker stop web), or free the port some other way, then enable the proxy again.";
    fake.state.proxySetup.refusal = { code: "conflict", reason: "proxy_ports_busy", message };
    expect(await enableProxyAction("s1")).toEqual({ ok: false, error: message, reason: "proxy_ports_busy" });
    expect(audits).toEqual([]);
    expect(refreshed).toEqual([]);
  });

  it("explains an agent from before the endpoint, and an agent that does not answer", async () => {
    fake.state.proxySetup.supported = false;
    const old = await enableProxyAction("s1");
    expect(old.ok ? "" : old.error).toContain("too old");
    fake.state.proxySetup.supported = true;
    fake.setDown(true);
    const down = await enableProxyAction("s1");
    expect(down).toMatchObject({ ok: false });
    expect(down.ok ? "" : down.error).toContain("not available");
    expect(audits).toEqual([]);
  });

  it("does not answer for a server that is gone, read-only here, or a machine that serves nothing, and sends nothing", async () => {
    expect(await enableProxyAction("nope")).toMatchObject({ ok: false });
    servers.set("s1", { ...servers.get("s1")!, deploySecret: null });
    expect(await enableProxyAction("s1")).toMatchObject({ ok: false });
    servers.set("s1", { ...servers.get("s1")!, deploySecret: "x", transport: "relay", serves: false });
    expect(await enableProxyAction("s1")).toMatchObject({ ok: false });
    expect(fake.requests).toEqual([]);
  });

  it("is refused while the session is locked (step-up), before anything reaches the server", async () => {
    state.locked = true;
    const r = await enableProxyAction("s1");
    expect(r.ok).toBe(false);
    expect(isStepUpError(r.ok ? "" : r.error)).toBe(true);
    expect(state.asked[0].verdict).toMatchObject({ required: true });
    expect(fake.requests).toEqual([]);
    expect(audits).toEqual([]);
  });

  it("needs a session", async () => {
    anonymous = true;
    await expect(enableProxyAction("s1")).rejects.toThrow("NO_SESSION");
    expect(fake.requests).toEqual([]);
  });
});

describe("serverHasNoProxyAction", () => {
  it("says yes for a server without a proxy and no for one that has it, and writes nothing", async () => {
    expect(await serverHasNoProxyAction("s1")).toBe(true);
    fake.state.proxySetup.status = { configured: true, admin: "http://127.0.0.1:2019", answering: true, managed: false };
    expect(await serverHasNoProxyAction("s1")).toBe(false);
    expect(fake.writes).toEqual([]);
  });

  it("does not point at a card it cannot be sure of: an agent that does not say, or an unknown server, is no", async () => {
    fake.state.proxySetup.supported = false;
    expect(await serverHasNoProxyAction("s1")).toBe(false);
    fake.state.proxySetup.supported = true;
    fake.setDown(true);
    expect(await serverHasNoProxyAction("s1")).toBe(false);
    expect(await serverHasNoProxyAction("nope")).toBe(false);
  });
});
