import { describe, expect, it } from "vitest";
import {
  FOOTER_NAV,
  NAV,
  activeNav,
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
  projectsEntryLit,
  safeReturnPath,
  serverCrumbs,
  serverHref,
  serverTabs,
  serversEntryLit,
  serviceCrumbs,
  serviceHref,
  sidebarActive,
} from "@/lib/nav-core";

describe("the sidebar", () => {
  it("lists Home, Projects, Environments, Servers, Delivery and Activity, with Connections and Settings in the footer", () => {
    expect(NAV.map((n) => n.label)).toEqual(["Home", "Projects", "Environments", "Servers", "Delivery", "Activity"]);
    expect(FOOTER_NAV.map((n) => [n.label, n.href])).toEqual([
      ["Connections", "/settings/connections"],
      ["Settings", "/settings"],
    ]);
  });

  it("lights Home only on the home page, and an entry for every route nested under it", () => {
    expect(activeNav("/")).toBe("/");
    expect(activeNav("/nope")).toBeNull();
    expect(activeNav("/projects/shop/services/web")).toBe("/projects");
    expect(activeNav("/environments")).toBe("/environments");
    expect(activeNav("/servers/s1/proxy")).toBe("/servers");
    expect(activeNav("/delivery")).toBe("/delivery");
    expect(activeNav("/activity")).toBe("/activity");
    expect(activeNav("/settings/security")).toBe("/settings");
  });

  it("lights Connections, not Settings, under /settings/connections: the most specific entry wins", () => {
    expect(activeNav("/settings/connections")).toBe("/settings/connections");
    expect(activeNav("/settings/connections/telegram/ops")).toBe("/settings/connections");
  });

  it("lights Projects for a deployment, which belongs to a service of a project", () => {
    expect(activeNav("/deployments/d1")).toBe("/projects");
  });

  it("does not take a longer name for a prefix", () => {
    expect(activeNav("/projectsx")).toBeNull();
  });

  it("says which project and which server a path is on, and where the add pages are", () => {
    expect(sidebarActive("/projects/shop/routes")).toEqual({ section: "/projects", server: null, project: "shop", addServer: false, addProject: false });
    expect(sidebarActive("/projects/new")).toMatchObject({ project: null, addProject: true });
    expect(sidebarActive("/servers/s1")).toMatchObject({ section: "/servers", server: "s1" });
    expect(sidebarActive("/servers/new")).toMatchObject({ server: null, addServer: true });
    expect(sidebarActive("/deployments/d1", "shop")).toMatchObject({ section: "/projects", project: "shop" });
    expect(sidebarActive("/deployments/d1")).toMatchObject({ section: "/projects", project: null });
    expect(activeProjectName("/projects/a%20b")).toBe("a b");
    expect(activeProjectName("/projects/%E0%A4")).toBeNull();
    expect(activeServerId("/servers/s%201/proxy")).toBe("s 1");
  });

  it("lights the entry itself only where the list under it does not stand for the place", () => {
    expect(serversEntryLit("/servers", true)).toBe(true);
    expect(serversEntryLit("/servers/s1", true)).toBe(false);
    expect(serversEntryLit("/servers/s1", false)).toBe(true);
    expect(serversEntryLit("/projects", false)).toBe(false);
    expect(projectsEntryLit("/projects", true)).toBe(true);
    expect(projectsEntryLit("/projects/shop", true)).toBe(false);
    expect(projectsEntryLit("/projects/shop", false)).toBe(true);
    expect(projectsEntryLit("/projects/new", true)).toBe(false);
    expect(projectsEntryLit("/deployments/d1", true, "shop")).toBe(false);
    expect(projectsEntryLit("/deployments/d1", true)).toBe(true);
    expect(projectsEntryLit("/servers", true)).toBe(false);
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
    expect(tabs.map((t) => t.id)).toEqual(["services", "environments", "routes", "resources", "connections", "config", "activity"]);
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
    expect(serverTabs("s1").map((t) => t.id)).toEqual(["overview", "proxy", "system", "observed", "settings"]);
    expect(serverTabs("s1", true).map((t) => t.href)).toEqual(["/servers/s1", "/servers/s1/system", "/servers/s1/settings"]);
    expect(activeServerTab("/servers/s1/observed", "s1")).toBe("observed");
    expect(activeServerTab("/servers/s1/system", "s1")).toBe("system");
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
