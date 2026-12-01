import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Observed, ProxyView } from "@/contract/types";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { deployment, meta, service, snapshot } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-server-pages-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// What a server page may read: the fleet cache's snapshot, and nothing else of the agent apart from what it names.
const loaders = vi.hoisted(() => ({
  serverSnapshot: vi.fn(),
  serverDisk: vi.fn(),
  serverHostHistory: vi.fn(),
}));
vi.mock("@/lib/server-data", () => loaders);
vi.mock("@/lib/capabilities", () => ({ loadCapabilities: async () => ({ capabilities: [], connection_types: [], events: [] }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  },
  usePathname: () => "/servers/s1",
  useRouter: () => ({ refresh() {} }),
}));
vi.mock("@/app/adopt-actions", () => ({ adoptAction: vi.fn() }));
vi.mock("@/components/servers/observed/AdoptDialog", () => ({ AdoptDialog: ({ container }: { container: string }) => createElement("button", null, `Adopt ${container}`) }));

const { TooltipProvider } = await import("@/components/ui/tooltip");
const { default: ProxyPage } = await import("@/app/(app)/servers/[id]/(tabs)/proxy/page");
const { default: ObservedPage } = await import("@/app/(app)/servers/[id]/(tabs)/observed/page");
const { ServerTabsBar } = await import("@/components/servers/ServerTabsBar");
const { BuildSection, ProxySection, ServicesSection, StatusSection, StorageSection } = await import("@/components/servers/ServerOverview");
const { ProxyOverview } = await import("@/components/servers/ProxyOverview");

const params = Promise.resolve({ id: "s1" });
const html = (node: ReactNode): string => renderToStaticMarkup(createElement(TooltipProvider, null, node));

const proxy = (over: Partial<ProxyView> = {}): ProxyView => ({
  type: "caddy",
  admin: "http://caddy:2019",
  in_sync: true,
  generated: '{"projects":{}}',
  routes: [{ kind: "service", hosts: ["shop.example.com"], service: { project: "shop", service: "web", env: "production" }, target: "web:3000", version: "v2", running: true }],
  unrouted: [],
  ...over,
});

const observed = (over: Partial<Observed> = {}): Observed => ({
  container: "legacy-db",
  image: "postgres:15",
  state: "running",
  status: "Up 3 days",
  created: "2026-11-01T10:00:00Z",
  ports: [],
  volumes: [],
  adoptable: true,
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe("the overview's status", () => {
  it("shows nothing for a healthy server, and nothing about a service that is down (its row says it)", () => {
    expect(html(StatusSection({ snapshot: snapshot() }))).toBe("");
    const s = snapshot({ projects: [{ ...snapshot().projects[0], services: [service({ state: "down", state_reason: "exited (1)" })] }] });
    expect(html(StatusSection({ snapshot: s }))).toBe("");
  });

  it("says the agent does not answer, with why and since when, for a server that is down", () => {
    const out = html(StatusSection({ snapshot: snapshot({ reach: "down", error: "connect ECONNREFUSED", lastSeen: null }) }));
    expect(out).toContain("The agent does not answer");
    expect(out).toContain("connect ECONNREFUSED");
    expect(out).toContain("never had an answer");
  });
});

describe("the sections of the overview", () => {
  it("lists the services placed here, with links to the jobs and databases pages when there are some", () => {
    const s = snapshot({ projects: [{ ...snapshot().projects[0], services: [service(), service({ service: "nightly", kind: "job" }), service({ service: "db", kind: "database" })] }] });
    const out = html(ServicesSection({ snapshot: s }));
    expect(out).toContain("shop/web");
    expect(out).toContain('href="/servers/s1/jobs"');
    expect(out).toContain('href="/servers/s1/databases"');
    expect(out).toContain('href="/servers/s1/containers"');
  });

  it("gives the cause under a service that is down, and drops the section when none is placed here", () => {
    const s = snapshot({ projects: [{ ...snapshot().projects[0], services: [service({ state: "down", state_reason: "exited (1)" })] }] });
    const out = html(ServicesSection({ snapshot: s }));
    expect(out).toContain("exited (1)");
    expect(out).toContain("Down");
    expect(html(ServicesSection({ snapshot: snapshot({ projects: [] }) }))).toBe("");
  });

  it("shows the build queue from System.build and what is kept from System.storage", () => {
    const s = snapshot();
    expect(html(BuildSection({ snapshot: s }))).toContain("Idle");
    const out = html(StorageSection({ snapshot: s }));
    expect(out).toContain("Storage and retention");
    expect(out).toContain("The latest 50 of each service and environment");
  });

  it("shows nothing about the machine when the agent gave no system", () => {
    const s = snapshot({ system: undefined });
    expect(html(BuildSection({ snapshot: s }))).toBe("");
    expect(html(StorageSection({ snapshot: s }))).toBe("");
  });

  it("sums the proxy up in a line, with drift said as drift", () => {
    expect(html(ProxySection({ snapshot: snapshot({ proxy: proxy() }) }))).toContain("In sync");
    expect(html(ProxySection({ snapshot: snapshot({ proxy: proxy({ in_sync: false }) }) }))).toContain("Out of sync");
    expect(html(ProxySection({ snapshot: snapshot({ proxy: proxy({ in_sync: undefined, live_error: "admin refused" }) }) }))).toContain("Not readable");
  });
});

describe("the proxy page", () => {
  it("shows routes, services without a route, the generated configuration and DNS as Planned", () => {
    const out = html(
      createElement(ProxyOverview, {
        proxy: proxy({ in_sync: false, unrouted: [{ project: "shop", service: "worker", env: "production", reason: "its first deployment has not succeeded" }] }),
        capabilities: [],
      }),
    );
    expect(out).toContain("shop.example.com");
    expect(out).toContain("Out of sync");
    expect(out).toContain("its first deployment has not succeeded");
    expect(out).toContain("Planned");
    expect(out).toContain("Generated configuration");
  });

  it("reads the proxy from the snapshot and the registry, and sends a machine that serves nothing back to the overview", async () => {
    loaders.serverSnapshot.mockResolvedValue(snapshot({ proxy: proxy() }));
    expect(html((await ProxyPage({ params })) as ReactElement)).toContain("shop.example.com");
    loaders.serverSnapshot.mockResolvedValue(snapshot({ server: meta({ transport: "relay", serves: false }), proxy: undefined }));
    await expect(ProxyPage({ params })).rejects.toMatchObject({ to: "/servers/s1" });
  });

  it("says it cannot tell when the server does not answer", async () => {
    loaders.serverSnapshot.mockResolvedValue(snapshot({ reach: "down", error: "no route to host", proxy: undefined }));
    expect(html((await ProxyPage({ params })) as ReactElement)).toContain("cannot be listed");
  });
});

describe("the observed page", () => {
  it("lists the containers no file declares, each with its adoption", async () => {
    loaders.serverSnapshot.mockResolvedValue(snapshot({ observed: [observed(), observed({ container: "scratch", adoptable: false, reason: "it has no image tag" })] }));
    const out = html((await ObservedPage({ params })) as ReactElement);
    expect(out).toContain("Adopt legacy-db");
    expect(out).toContain("it has no image tag");
    expect(out).toContain('href="/servers/s1/containers/legacy-db"');
  });

  it("offers no adoption on a server that cannot deploy", async () => {
    loaders.serverSnapshot.mockResolvedValue(snapshot({ server: meta({ canDeploy: false }), observed: [observed()] }));
    const out = html((await ObservedPage({ params })) as ReactElement);
    expect(out).not.toContain("Adopt legacy-db");
    expect(out).toContain("Read-only");
  });

  it("says nothing is observed when every container is declared", async () => {
    loaders.serverSnapshot.mockResolvedValue(snapshot());
    expect(html((await ObservedPage({ params })) as ReactElement)).toContain("Nothing observed");
  });
});

describe("the tab bar", () => {
  const tabsOf = async (s: ServerSnapshot, machine = false) => {
    loaders.serverSnapshot.mockResolvedValue(s);
    const element = (await ServerTabsBar({ serverId: "s1", machine })) as ReactElement<{ tabs: { id: string; count?: number; attention?: { tone: string } }[] }>;
    return element.props.tabs;
  };

  it("counts the observed containers and puts a dot on the proxy while it drifts", async () => {
    const tabs = await tabsOf(snapshot({ observed: [observed()], proxy: proxy({ in_sync: false }), deployments: [deployment()] }));
    expect(tabs.map((t) => t.id)).toEqual(["overview", "proxy", "system", "observed", "settings"]);
    expect(tabs.find((t) => t.id === "observed")?.count).toBe(1);
    expect(tabs.find((t) => t.id === "proxy")?.attention?.tone).toBe("warning");
  });

  it("has no dot on a server that is fine, and only an overview, system and settings on a machine that serves nothing", async () => {
    expect((await tabsOf(snapshot())).filter((t) => t.attention)).toEqual([]);
    expect((await tabsOf(snapshot({ server: meta({ transport: "relay", serves: false }) }), true)).map((t) => t.id)).toEqual(["overview", "system", "settings"]);
  });
});
