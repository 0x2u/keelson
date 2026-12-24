import { describe, expect, it } from "vitest";
import {
  SIDEBAR_ITEMS,
  sidebarItems,
  FLEET_TABS,
  activeFleetTab,
  activeProjectName,
  activeProjectTab,
  activeServerId,
  activeServerTab,
  activityHref,
  deploymentHref,
  environmentsHref,
  newProjectHref,
  projectCrumbs,
  projectHref,
  projectOfCrumbs,
  projectTabHref,
  projectTabs,
  safeReturnPath,
  scopeOf,
  serverCrumbs,
  serverHref,
  serverTabs,
  serviceCrumbs,
  serviceHref,
} from "@/lib/nav-core";

describe("the fleet tabs", () => {
  it("lists Overview, Projects, Servers, Environments, Activity, Delivery and Settings", () => {
    expect(FLEET_TABS.map((n) => n.label)).toEqual(["Overview", "Projects", "Servers", "Environments", "Activity", "Delivery", "Settings"]);
  });

  it("lights Overview only on its own page, and a tab for every route nested under it", () => {
    expect(activeFleetTab("/")).toBe("/");
    expect(activeFleetTab("/nope")).toBeNull();
    expect(activeFleetTab("/projects/new")).toBe("/projects");
    expect(activeFleetTab("/servers/new")).toBe("/servers");
    expect(activeFleetTab("/settings/connections")).toBe("/settings");
  });

  it("lights Projects for a deployment, which belongs to a service of a project", () => {
    expect(activeFleetTab("/deployments/d1")).toBe("/projects");
  });

  it("does not take a longer name for a prefix", () => {
    expect(activeFleetTab("/projectsx")).toBeNull();
  });
});

describe("scopes", () => {
  it("puts a project's pages, a server's pages and the rest in their scope", () => {
    expect(scopeOf("/projects/shop/routes")).toEqual({ kind: "project", project: "shop" });
    expect(scopeOf("/projects/shop/services/web")).toEqual({ kind: "project", project: "shop" });
    expect(scopeOf("/projects/new")).toEqual({ kind: "fleet" });
    expect(scopeOf("/projects")).toEqual({ kind: "fleet" });
    expect(scopeOf("/servers/s1/proxy")).toEqual({ kind: "server", server: "s1" });
    expect(scopeOf("/servers/new")).toEqual({ kind: "fleet" });
    expect(scopeOf("/settings/security")).toEqual({ kind: "fleet" });
  });

  it("takes the project a page says it belongs to when its address does not", () => {
    expect(scopeOf("/deployments/d1", "shop")).toEqual({ kind: "project", project: "shop" });
    expect(scopeOf("/deployments/d1")).toEqual({ kind: "fleet" });
  });

  it("decodes names, and refuses a broken escape", () => {
    expect(activeProjectName("/projects/a%20b")).toBe("a b");
    expect(activeProjectName("/projects/%E0%A4")).toBeNull();
    expect(activeServerId("/servers/s%201/proxy")).toBe("s 1");
  });
});

describe("addresses", () => {
  it("escapes names, and puts the environment of a service in the query", () => {
    expect(projectHref("my shop")).toBe("/projects/my%20shop");
    expect(serverHref("s1")).toBe("/servers/s1");
    expect(deploymentHref("d/1")).toBe("/deployments/d%2F1");
    expect(serviceHref({ project: "shop", service: "web", env: "pr-4" })).toBe("/projects/shop/services/web?env=pr-4");
    expect(environmentsHref()).toBe("/environments");
    expect(environmentsHref("shop")).toBe("/environments?project=shop");
  });

  it("builds the Activity address from what is set", () => {
    expect(activityHref()).toBe("/activity");
    expect(activityHref({})).toBe("/activity");
    expect(activityHref({ kind: "security" })).toBe("/activity?kind=security");
    expect(activityHref({ server: "s1", project: "shop", service: "web", kind: "change", actor: "token:ci" })).toBe("/activity?server=s1&project=shop&service=web&kind=change&actor=token%3Aci");
    expect(activityHref({ project: "my shop" })).toBe("/activity?project=my+shop");
  });

  it("builds the address of New project from the server and repository it was opened for only", () => {
    expect(newProjectHref()).toBe("/projects/new");
    expect(newProjectHref({ server: "s1", repo: ["acme/shop", "x"], other: "y", empty: "" })).toBe("/projects/new?server=s1&repo=acme%2Fshop");
  });
});

describe("project tabs", () => {
  it("has no Pipelines tab, Services at the project's own address, counts and dots only where given", () => {
    const tabs = projectTabs("shop", { services: 3 }, ["config"]);
    expect(tabs.map((t) => t.id)).toEqual(["services", "environments", "activity", "config", "routes", "resources", "connections"]);
    expect(tabs[0]).toEqual({ id: "services", label: "Services", href: "/projects/shop", count: 3, attention: false });
    expect(tabs.find((t) => t.id === "config")).toMatchObject({ href: "/projects/shop/config", attention: true });
    expect(tabs[1]).not.toHaveProperty("count");
  });

  it("finds the tab of a path; a service or a deployment belongs to Services", () => {
    expect(activeProjectTab("/projects/shop/routes", "shop")).toBe("routes");
    expect(activeProjectTab("/projects/shop/services/web", "shop")).toBe("services");
    expect(activeProjectTab("/projects/shop", "shop")).toBe("services");
    expect(activeProjectTab("/projects/shop/environmentsx", "shop")).toBe("services");
    expect(projectTabHref("shop", "environments")).toBe("/projects/shop/environments");
  });
});

describe("server tabs", () => {
  it("offers a machine that only builds its overview, system and settings", () => {
    expect(serverTabs("s1").map((t) => t.id)).toEqual(["overview", "containers", "databases", "traffic", "system", "jobs", "images", "proxy", "observed", "config", "settings"]);
    expect(serverTabs("s1", true).map((t) => t.href)).toEqual(["/servers/s1", "/servers/s1/system", "/servers/s1/settings"]);
    // A machine that only builds has three pages: none is put aside, or its settings would be behind a button.
    expect(serverTabs("s1", true).some((t) => t.more)).toBe(false);
    expect(serverTabs("s1").find((t) => t.id === "settings")?.more).toBe(true);
    expect(activeServerTab("/servers/s1/observed", "s1")).toBe("observed");
    expect(activeServerTab("/servers/s1/jobs/nightly", "s1")).toBe("jobs");
    expect(activeServerTab("/servers/s1", "s1")).toBe("overview");
  });
});

describe("breadcrumbs", () => {
  it("shows the server as a link only when there is more below it", () => {
    const s = { id: "s1", name: "vps-1" };
    expect(serverCrumbs(s)).toEqual([{ label: "Servers", href: "/servers" }, { label: "vps-1" }]);
    expect(serverCrumbs(s, { label: "Proxy" })[1]).toEqual({ label: "vps-1", href: "/servers/s1" });
  });

  it("goes Projects, project, service (with its environment unless production)", () => {
    expect(projectCrumbs("shop")).toEqual([{ label: "Projects", href: "/projects" }, { label: "shop" }]);
    const web = serviceCrumbs({ project: "shop", service: "web", env: "staging" }, { label: "Deployment d1" });
    expect(web.map((c) => c.label)).toEqual(["Projects", "shop", "web (staging)", "Deployment d1"]);
    expect(web[2].href).toBe("/projects/shop/services/web?env=staging");
    expect(serviceCrumbs({ project: "shop", service: "web", env: "production" })[2]).toEqual({ label: "web" });
  });

  it("reads the project of a trail back from its links", () => {
    expect(projectOfCrumbs(projectCrumbs("my shop", { label: "Routes" }))).toBe("my shop");
    expect(projectOfCrumbs(serverCrumbs({ id: "s1", name: "x" }))).toBeNull();
    expect(projectOfCrumbs(projectCrumbs("shop"))).toBeNull();
    expect(projectOfCrumbs(undefined)).toBeNull();
  });
});

describe("where a form returns to", () => {
  it("accepts a page of this dashboard about a project, a server, a deployment, an environment or the settings", () => {
    for (const ok of ["/projects/shop", "/projects/shop/routes?x=1", "/servers/s1/proxy", "/deployments/d1", "/environments?project=shop", "/settings/connections", "/projects#top"]) {
      expect(safeReturnPath(ok), ok).toBe(ok);
    }
    expect(safeReturnPath(["/projects/a", "/evil"])).toBe("/projects/a");
  });

  it("refuses everything that could leave the site or hide where it goes", () => {
    for (const bad of ["https://evil.test/projects", "//evil.test/projects", "/\\evil.test", "/projects/../..", "/projects/%2e/x/./y", "/projects/a\nb", "/", "/login", "/projectsx", "", undefined, "projects/a", `/projects/${"a".repeat(600)}`]) {
      expect(safeReturnPath(bad), String(bad)).toBeNull();
    }
  });
});

describe("the sidebar's lists", () => {
  const items = Array.from({ length: SIDEBAR_ITEMS + 3 }, (_, i) => ({ key: `p${i}` }));

  it("shows the first ones and says how many are left", () => {
    expect(sidebarItems(items.slice(0, SIDEBAR_ITEMS), null)).toEqual({ shown: items.slice(0, SIDEBAR_ITEMS), hidden: 0 });
    expect(sidebarItems(items, "p0")).toEqual({ shown: items.slice(0, SIDEBAR_ITEMS), hidden: 3 });
  });

  it("always shows the one that is open", () => {
    const { shown, hidden } = sidebarItems(items, `p${SIDEBAR_ITEMS + 1}`);
    expect(shown.at(-1)).toEqual({ key: `p${SIDEBAR_ITEMS + 1}` });
    expect(hidden).toBe(2);
  });
});
