import { describe, expect, it } from "vitest";
import type { ProxyEnableResult, ProxyStatus } from "@/contract/types";
import { AgentError, parseErrorBody } from "@/lib/agent-core";
import { confirmText, describeFailure, dnsTarget, nextSteps, noProxy, proxyTab, summary, whatHappens } from "@/lib/proxy-enable-core";

const status = (over: Partial<ProxyStatus> = {}): ProxyStatus => ({ configured: true, admin: "http://127.0.0.1:2019", answering: true, managed: false, ...over });
const container = { name: "keelson-proxy", image: "caddy:2-alpine", state: "running" };

describe("what the Proxy tab shows", () => {
  it("offers the card to a server that has no proxy, and notes a Caddy somebody else runs", () => {
    expect(proxyTab(status({ configured: false, answering: false }))).toEqual({ kind: "enable", external: false, admin: "http://127.0.0.1:2019" });
    expect(proxyTab(status({ configured: false, answering: true }))).toMatchObject({ kind: "enable", external: true });
    // A container of Keelson that runs and is not in the file: nothing foreign is answering.
    expect(proxyTab(status({ configured: false, answering: true, managed: true, container }))).toMatchObject({ kind: "enable", external: false });
  });

  it("shows what is there for a configured proxy, and offers to start Caddy again only when the container is Keelson's and silent", () => {
    expect(proxyTab(status())).toEqual({ kind: "ready" });
    expect(proxyTab(status({ managed: true, container }))).toEqual({ kind: "ready" });
    expect(proxyTab(status({ managed: true, answering: false, container: { ...container, state: "exited" } }))).toEqual({ kind: "repair", container: "keelson-proxy", state: "exited" });
    // A Caddy somebody else runs that is down is theirs to start: the dashboard has no container to offer.
    expect(proxyTab(status({ answering: false }))).toEqual({ kind: "ready" });
  });

  it("says when the agent is older than the endpoint or did not answer", () => {
    expect(proxyTab("unsupported")).toEqual({ kind: "unsupported" });
    expect(proxyTab(null)).toEqual({ kind: "unknown" });
  });

  it("tells a server without a proxy from one that cannot say, for the route editor's pointer", () => {
    expect(noProxy(status({ configured: false }))).toBe(true);
    expect(noProxy(status())).toBe(false);
    expect(noProxy(null)).toBe(false);
    expect(noProxy("unsupported")).toBe(false);
  });
});

describe("the words of the card", () => {
  const plain = { kind: "enable", external: false, admin: "http://127.0.0.1:2019" } as const;

  it("says what will happen: a container, ports 80 and 443, certificates by themselves", () => {
    const text = whatHappens(plain).join(" ");
    expect(text).toContain("container");
    expect(text).toContain("ports 80 and 443");
    expect(text).toContain("certificates");
    expect(confirmText(plain, "server-a")).toContain("takes ports 80 and 443");
  });

  it("says that a Caddy already there is driven, not replaced by a container", () => {
    const external = { ...plain, external: true };
    expect(whatHappens(external).join(" ")).toContain("no container is started");
    expect(confirmText(external, "server-a")).toContain("No container is started");
  });

  it("names the address of the DNS record when it is known, and does not guess it from a host name", () => {
    expect(dnsTarget({ url: "https://203.0.113.7:7070", publicIp: null })).toBe("203.0.113.7");
    expect(dnsTarget({ url: "https://server-a.example.com:7070", publicIp: null })).toBeNull();
    expect(dnsTarget({ url: "", publicIp: null })).toBeNull();
    expect(dnsTarget({ url: "https://server-a.example.com:7070", publicIp: "203.0.113.9" })).toBe("203.0.113.9");
    expect(nextSteps("203.0.113.7")[1]).toContain("points at 203.0.113.7");
    expect(nextSteps(null)[1]).toContain("this server's public address");
    expect(nextSteps(null)[0]).toContain("Add a route");
  });

  it("titles each outcome and keeps the agent's sentence", () => {
    const result = (outcome: ProxyEnableResult["outcome"]): ProxyEnableResult => ({ outcome, managed: true, config_written: false, in_sync: true, message: "m" });
    expect(summary(result("enabled"))).toEqual({ title: "The proxy is on", detail: "m" });
    expect(summary(result("repaired")).title).toBe("Caddy runs again");
    expect(summary(result("already_enabled")).title).toBe("The proxy was already on");
    expect(summary(result("configured")).title).toBe("The proxy is on");
  });
});

describe("how a failure is put", () => {
  it("keeps the agent's sentence and its reason", () => {
    const body = parseErrorBody({ error: "Port 80 is already in use by the container web. Stop it (docker stop web), then enable the proxy again.", code: "conflict", reason: "proxy_ports_busy" });
    expect(describeFailure(new AgentError(409, body!.error, body))).toEqual({ error: body!.error, reason: "proxy_ports_busy" });
  });

  it("explains an agent that has no such route, and one that cannot be reached", () => {
    expect(describeFailure(new AgentError(404, "no such route", parseErrorBody({ error: "no such route", code: "not_found" }))).error).toContain("too old");
    expect(describeFailure(new AgentError(0, "cannot reach the agent: connection refused")).error).toBe("The dashboard cannot reach the agent: connection refused");
  });

  it("says a signed request is refused when the server is read-only here, and that a slow answer is not a failure of Caddy", () => {
    expect(describeFailure(new AgentError(403, "read-only", parseErrorBody({ error: "read-only", code: "forbidden" }))).error).toContain("read-only");
    expect(describeFailure(Object.assign(new Error("timed out"), { name: "TimeoutError" })).error).toContain("Caddy may still be starting");
    expect(describeFailure(new Error("boom")).error).toBe("Enabling the proxy failed unexpectedly.");
  });
});
