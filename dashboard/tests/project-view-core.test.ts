import { describe, expect, it } from "vitest";
import type { ConnectionView, RouteView } from "@/contract/types";
import { connectionsUsed, pickPlacement, previewTemplates, projectEntryHref, projectRows, projectTabsOf, resourcesOf, routeTarget, serviceRows, sortedIssues } from "@/lib/project-view-core";
import { groupProjects } from "@/lib/projects-core";
import { NOW, environment, project, service, snapshot } from "./fixtures";

const group = (...p: Parameters<typeof project>) => groupProjects([snapshot({ projects: [project(...p)] })]);
const conn = (over: Partial<ConnectionView> = {}): ConnectionView => ({ name: "telegram/ops", type: "telegram", defined: true, fields: {}, secrets_set: ["token"], missing: [], used_by: [], ...over });
const route = (over: Partial<RouteView> = {}): RouteView => ({ env: "production", hosts: ["shop.example"], to: ["web"], paths: [], headers: {}, allow: [], ...over });

describe("where a project opens", () => {
  it("opens the service of a project that has one", () => {
    const [p] = group();
    expect(projectEntryHref(p)).toBe("/projects/shop/services/web?env=production");
    expect(projectRows([p], NOW)[0].href).toBe("/projects/shop/services/web?env=production");
  });
  it("opens its page when it has several services", () => {
    const [p] = group({ environments: [environment({ services: ["web", "worker"] })], services: [service(), service({ service: "worker" })] });
    expect(projectEntryHref(p)).toBe("/projects/shop");
  });
});

describe("the list", () => {
  it("counts services, previews and what needs a look, and puts a problem first", () => {
    const [ok] = group();
    const [bad] = groupProjects([snapshot({ projects: [project({ name: "api", services: [service({ project: "api", state: "down" })], environments: [environment({ state: "down" })] })] })]);
    const rows = projectRows([ok, bad], NOW);
    expect(rows.map((r) => r.name)).toEqual(["api", "shop"]);
    expect(rows[1]).toMatchObject({ services: 1, previews: 0, stale: 0, issues: 0, servers: ["vps-1"] });
  });
  it("shows a disabled project as such", () => {
    expect(projectRows(group({ enabled: false }), NOW)[0].state.label).toBe("Disabled");
  });
});

describe("the project page", () => {
  it("picks the placement of the server asked, else the first", () => {
    const p = groupProjects([snapshot({ projects: [project()] }), snapshot({ server: { id: "s2", name: "vps-2", url: "https://vps-2", transport: "direct", serves: true, canDeploy: true }, projects: [project()] })])[0];
    expect(pickPlacement(p, "s2").server.id).toBe("s2");
    expect(pickPlacement(p, "nope").server.id).toBe(p.placements[0].server.id);
  });
  it("opens, by default, the server that runs the project, not the one that only builds it", () => {
    const builder = snapshot({ server: { id: "b", name: "builder", url: "https://b", transport: "direct", serves: true, canDeploy: true }, projects: [project({ services: [] })] });
    const runner = snapshot({ server: { id: "r", name: "runner", url: "https://r", transport: "direct", serves: true, canDeploy: true }, projects: [project()] });
    const p = groupProjects([builder, runner])[0];
    expect(p.placements[0].server.id).toBe("b");
    expect(pickPlacement(p).server.id).toBe("r");
    expect(pickPlacement(p, "b").server.id).toBe("b");
  });
  it("lays out one row per service with a cell per environment", () => {
    const [p] = group({ environments: [environment(), environment({ name: "staging" })], services: [service(), service({ env: "staging" })] });
    const rows = serviceRows(p.placements[0]);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0].cells).sort()).toEqual(["production", "staging"]);
  });
  it("says where a route goes", () => {
    expect(routeTarget(route())).toBe("web");
    expect(routeTarget(route({ to: [], upstream: "http://127.0.0.1:9000" }))).toBe("http://127.0.0.1:9000");
    expect(routeTarget(route({ to: [], redirect: { to: "https://x", code: 301 } }))).toBe("301 to https://x");
    expect(routeTarget(route({ to: [] }))).toBe("nothing");
  });
  it("lists volumes, databases and declared secrets", () => {
    const [p] = group({ volumes: ["data"], secrets: ["B", "A"], services: [service(), service({ service: "db", kind: "database", database: { engine: "postgres", managed: true, has_password: true } })] });
    expect(resourcesOf(p.placements[0])).toMatchObject({ volumes: ["data"], secrets: ["A", "B"], databases: [{ service: "db", engine: "postgres", managed: true }] });
  });
  it("sorts issues errors first, then by line", () => {
    const issues = [{ severity: "warning", message: "w", line: 1 }, { severity: "error", message: "e2", line: 9 }, { severity: "error", message: "e1", line: 2 }] as never[];
    expect(sortedIssues(issues).map((i) => i.message)).toEqual(["e1", "e2", "w"]);
  });
  it("lists the templates with the services a preview would get, without databases", () => {
    const [p] = group({
      environments: [environment({ services: ["web", "db"] }), environment({ name: "previews", kind: "template", from: "production", per: "pull_request", ttl_seconds: 3600 })],
      services: [service(), service({ service: "db", kind: "database" })],
    });
    expect(previewTemplates(p.placements[0])).toEqual([{ name: "previews", per: "pull_request", ttlSeconds: 3600, services: [{ name: "web", kind: "container" }] }]);
  });
});

describe("the connections a project uses", () => {
  const withUse = (use: object) => group({ uses: [{ connection: "telegram/ops" }], services: [service({ uses: [use] })] })[0].placements[0];
  it("is ok for a defined, complete connection and names who takes it", () => {
    const pl = withUse({ connection: "telegram/ops" });
    expect(connectionsUsed(pl, [conn()])).toEqual([{ name: "telegram/ops", kind: "connection", status: "ok", detail: "", by: ["web"] }]);
  });
  it("says absent, undefined and incomplete in words", () => {
    const pl = withUse({ connection: "telegram/ops" });
    expect(connectionsUsed(pl, [])[0]).toMatchObject({ status: "absent" });
    expect(connectionsUsed(pl, [conn({ defined: false })])[0]).toMatchObject({ status: "undefined" });
    expect(connectionsUsed(pl, [conn({ missing: ["token"] })])[0]).toMatchObject({ status: "incomplete", detail: "missing token" });
  });
  it("marks the connections tab when one is broken, and counts the tabs", () => {
    const pl = withUse({ connection: "telegram/ops" });
    const tabs = projectTabsOf(pl, []);
    expect(tabs.find((t) => t.id === "connections")).toMatchObject({ count: 1, attention: true });
    expect(projectTabsOf(pl, [conn()]).find((t) => t.id === "connections")?.attention).toBeFalsy();
  });
});
