import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ProxyView } from "@/contract/types";
import type { ProxyTab } from "@/lib/proxy-enable-core";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }) }));
vi.mock("@/app/proxy-actions", () => ({ enableProxyAction: async () => ({ ok: false, error: "x" }), serverHasNoProxyAction: async () => false }));

const { EnableProxy } = await import("@/components/servers/EnableProxy");
const { ProxyOverview } = await import("@/components/servers/ProxyOverview");
const { TooltipProvider } = await import("@/components/ui/overlay");

/** `createElement` without the component prop types. */
const h = createElement as unknown as (type: unknown, props: object | null, ...children: unknown[]) => ReactElement;
const html = (el: ReactElement) => renderToStaticMarkup(createElement(TooltipProvider, null, el));
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const base = { serverId: "s1", serverName: "server-a", canDeploy: true };
const existing = h("div", { "data-testid": "what-is-there" }, "the routes of the proxy");
const enable: ProxyTab = { kind: "enable", external: false, admin: "http://127.0.0.1:2019" };

describe("the Proxy tab of a server that has no proxy", () => {
  it("says in plain words what will happen, and offers the one primary button", () => {
    const out = html(h(EnableProxy, { ...base, tab: enable }));
    expect(out).toContain('data-testid="enable-proxy-card"');
    expect(text(out)).toContain("Serve your services on a domain");
    expect(text(out)).toContain("Keelson starts Caddy");
    expect(text(out)).toContain("ports 80 and 443");
    expect(text(out)).toContain("certificates by itself");
    expect(out).toMatch(/<button[^>]*data-testid="enable-proxy-button"[^>]*>[\s\S]*Enable the proxy/);
    // The card replaces what is there: there is nothing yet.
    expect(html(h(EnableProxy, { ...base, tab: enable }, existing))).not.toContain("what-is-there");
  });

  it("says a Caddy that somebody else runs will be driven, with no container started", () => {
    const out = text(html(h(EnableProxy, { ...base, tab: { ...enable, external: true } })));
    expect(out).toContain("already answers on http://127.0.0.1:2019");
    expect(out).toContain("no container is started");
  });

  it("disables the button, with its reason, on a server this dashboard cannot write to", () => {
    const out = html(h(EnableProxy, { ...base, canDeploy: false, tab: enable }));
    const button = /<button[^>]*data-testid="enable-proxy-button"[^>]*>/.exec(out)?.[0] ?? "";
    expect(button).toContain('data-gate="read-only"');
    expect(button).toMatch(/\sdisabled/);
  });
});

describe("the Proxy tab of a server that has one", () => {
  it("shows what is there, with no card", () => {
    const out = html(h(EnableProxy, { ...base, tab: { kind: "ready" } }, existing));
    expect(out).toContain("what-is-there");
    expect(out).not.toContain("enable-proxy");
  });

  it("offers to start Caddy again above what is there when its container does not run", () => {
    const out = html(h(EnableProxy, { ...base, tab: { kind: "repair", container: "keelson-proxy", state: "exited" } }, existing));
    expect(text(out)).toContain("Caddy is not answering (keelson-proxy is exited)");
    expect(text(out)).toContain("Start Caddy again");
    expect(out).toContain("what-is-there");
  });

  it("names the container Keelson runs on the proxy tile, and the admin address of a Caddy it does not", () => {
    const proxy: ProxyView = { type: "caddy", admin: "http://127.0.0.1:2019", in_sync: true, generated: "{}", routes: [], unrouted: [] };
    const managed = html(h(ProxyOverview, { proxy, capabilities: [], status: { configured: true, admin: proxy.admin, answering: true, managed: true, container: { name: "keelson-proxy", image: "caddy:2-alpine", state: "running" } } }));
    expect(text(managed)).toContain("Keelson runs it: keelson-proxy , running");
    const other = html(h(ProxyOverview, { proxy, capabilities: [], status: { configured: true, admin: proxy.admin, answering: true, managed: false } }));
    expect(text(other)).toContain("http://127.0.0.1:2019");
    expect(text(other)).not.toContain("Keelson runs it");
  });
});
