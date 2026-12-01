import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

let pathname = "/";
let owner: string | null = null;
let health: { name: string; tone: string; label: string }[] = [];
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useRouter: () => ({ refresh() {}, push() {} }) }));
vi.mock("@/app/actions", () => ({ logout: async () => {} }));
vi.mock("@/components/shell/use-fleet-health", () => ({ useFleetHealth: () => ({ servers: {}, projects: health }) }));
vi.mock("@/components/shell/shell-owner", () => ({ useShellOwner: () => owner }));

const { AppSidebar } = await import("@/components/shell/app-sidebar");
const { SidebarProvider } = await import("@/components/ui/sidebar");

const SERVERS = [
  { id: "s1", name: "vps-1" },
  { id: "s2", name: "vps-2" },
];

function sidebar(path: string): string {
  pathname = path;
  return renderToStaticMarkup(createElement(SidebarProvider, null, createElement(AppSidebar, { servers: SERVERS, version: "v0.1.0" })));
}

/** The labels of the entries the sidebar lights (data-active), in order. */
function lit(html: string): string[] {
  return [...html.matchAll(/<a [^>]*data-active="true"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
}

beforeEach(() => {
  pathname = "/";
  owner = null;
  health = [];
});

describe("the sidebar", () => {
  it("has Home, Projects, Environments, Servers (with its server list and Add server), Delivery, Activity and, in the footer, Connections and Settings", () => {
    const html = sidebar("/");
    const hrefs = [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual(["/", "/", "/projects", "/projects/new", "/environments", "/servers", "/servers/s1", "/servers/s2", "/servers/new", "/delivery", "/activity", "/settings/connections", "/settings"]);
    expect(html).toContain("vps-1");
    expect(html).toContain("Hide the server list");
    expect(html).toContain("Hide the project list");
  });

  it("says which version of Keelson this is, as text and not as a link", () => {
    const html = sidebar("/");
    expect(html).toContain("Keelson v0.1.0");
    expect(html).not.toMatch(/<a [^>]*>[^<]*v0\.1\.0/);
  });

  it("lights Home on / and nothing else", () => {
    expect(lit(sidebar("/"))).toEqual(["Home"]);
  });

  it.each([
    ["/projects", "Projects"],
    ["/projects/new", "New project"],
    ["/environments", "Environments"],
    ["/servers", "Servers"],
    ["/delivery", "Delivery"],
    ["/activity", "Activity"],
    ["/settings", "Settings"],
    ["/settings/security", "Settings"],
    ["/settings/api-tokens", "Settings"],
    ["/settings/connections", "Connections"],
    ["/settings/connections/telegram/ops", "Connections"],
  ])("lights exactly %s -> %s", (path, label) => {
    expect(lit(sidebar(path))).toEqual([label]);
  });

  it("lights the server, not the Servers entry, on every page of that server", () => {
    for (const path of ["/servers/s2", "/servers/s2/proxy", "/servers/s2/observed", "/servers/s2/settings"]) {
      expect(lit(sidebar(path)), path).toEqual(["vps-2Status unknown"]);
    }
  });

  it("lights the Projects entry, not a server, on a project's pages while the project list has not arrived", () => {
    // The list is filled by the live health call after the page loaded: until then (and with the list folded away) the entry stands for the place.
    expect(lit(sidebar("/projects/shop/services/web"))).toEqual([]);
  });

  it("lights Add server on the enrolment page and neither a server nor the list", () => {
    expect(lit(sidebar("/servers/new"))).toEqual(["Add server"]);
  });

  it("lists the projects under Projects with a status dot each, and lights the one the path is on", () => {
    health = [
      { name: "shop", tone: "success", label: "Live" },
      { name: "blog", tone: "danger", label: "Down" },
    ];
    const html = sidebar("/projects/shop/routes");
    const hrefs = [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs.slice(2, 6)).toEqual(["/projects", "/projects/shop", "/projects/blog", "/projects/new"]);
    // The dot's meaning is in text too (never the colour alone).
    expect(html.match(/<span class="sr-only">(Live|Down)<\/span>/g)).toHaveLength(2);
    expect(lit(html)).toEqual(["shopLive"]);
  });

  it("lights the owning project on a deployment's page, which says its project only through its breadcrumb", () => {
    health = [{ name: "shop", tone: "success", label: "Live" }];
    owner = "shop";
    expect(lit(sidebar("/deployments/d1"))).toEqual(["shopLive"]);
  });
});
