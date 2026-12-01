import { describe, expect, it } from "vitest";
import type { Observed, ProxyView } from "@/contract/types";
import { adoptChoice, adoptOutcome, adoptTargets, notAdoptable, suggestedService, type AdoptForm } from "@/lib/observed-core";
import { routeDns, routeRows, routesDown, syncView } from "@/lib/proxy-view-core";
import { containerHref, findContainer, keepsAContainer, serverServices, serviceTitle } from "@/lib/server-containers-core";
import { PROXY_STATES } from "@/lib/status-core";
import { environment, project, service } from "./fixtures";

const observed = (over: Partial<Observed> = {}): Observed => ({ container: "legacy", image: "nginx:1", state: "running", status: "Up", created: "2026-11-01T00:00:00Z", ports: [], volumes: [], adoptable: true, ...over });

describe("containers of a server", () => {
  const shop = project({ name: "shop", services: [service({ service: "web" }), service({ service: "api", env: "staging" }), service({ service: "api" })] });
  const blog = project({ name: "blog", services: [service({ project: "blog", service: "site", kind: "static" })] });

  it("orders the services by project, service, then environment", () => {
    expect(serverServices([shop, blog]).map(serviceTitle)).toEqual(["blog/site", "shop/api", "shop/api@staging", "shop/web"]);
  });
  it("makes the page's address from the reference, escaped as one segment", () => {
    expect(containerHref("s 1", "shop/web@production")).toBe("/servers/s%201/containers/shop%2Fweb%40production");
  });
  it("finds a service by its reference and an observed container by its name, the service first", () => {
    const snapshot = { projects: [shop], observed: [observed({ container: "legacy" }), observed({ container: "shop/web@production" })] };
    expect(findContainer(snapshot, "shop/web@production")).toMatchObject({ kind: "service", service: { service: "web" } });
    expect(findContainer(snapshot, "legacy")).toMatchObject({ kind: "observed", observed: { container: "legacy" } });
    expect(findContainer(snapshot, "nothing")).toBeNull();
  });
  it("keeps a container for a container and a database only", () => {
    expect(["container", "database", "job", "static", "files"].filter((k) => keepsAContainer(k as never))).toEqual(["container", "database"]);
  });
});

describe("adopting", () => {
  const shop = project({ name: "shop", environments: [environment({ name: "production" }), environment({ name: "staging" }), environment({ name: "pr-3", kind: "instance" }), environment({ name: "pr", kind: "template" })], hash: "h-shop" });
  const bare = project({ name: "bare", environments: [], hash: "h-bare" });
  const targets = adoptTargets([shop, bare]);
  const form = (over: Partial<AdoptForm> = {}): AdoptForm => ({ project: "shop", newProject: "", service: "legacy", env: "production", ...over });

  it("offers the declared environments, production when a project has none, and the file's hash", () => {
    expect(targets).toEqual([
      { project: "bare", hash: "h-bare", environments: ["production"] },
      { project: "shop", hash: "h-shop", environments: ["production", "staging"] },
    ]);
  });
  it("makes a service name of a container's name", () => {
    expect(suggestedService("My.App_1")).toBe("my-app_1");
    expect(suggestedService("_hidden")).toBe("hidden");
    expect(suggestedService("---")).toBe("service");
    expect(suggestedService("a".repeat(80))).toHaveLength(63);
  });
  it("writes on the hash of an existing project and on none for a new one", () => {
    expect(adoptChoice(form(), targets)).toEqual({ ok: true, choice: { project: "shop", service: "legacy", env: "production", baseHash: "h-shop" } });
    expect(adoptChoice(form({ project: "", newProject: " fresh " }), targets)).toEqual({ ok: true, choice: { project: "fresh", service: "legacy", env: "production" } });
  });
  it("names the field that is wrong", () => {
    expect(adoptChoice(form({ project: "", newProject: "Bad Name" }), targets)).toMatchObject({ ok: false, field: "newProject" });
    expect(adoptChoice(form({ project: "", newProject: "shop" }), targets)).toMatchObject({ ok: false, field: "newProject", message: expect.stringContaining("choose it instead") });
    expect(adoptChoice(form({ service: "Web!" }), targets)).toMatchObject({ ok: false, field: "service" });
    expect(adoptChoice(form({ env: "" }), targets)).toMatchObject({ ok: false, field: "env" });
  });
  it("gives the agent's reason for a container that cannot be adopted, and none for one that can", () => {
    expect(notAdoptable(observed())).toBeUndefined();
    expect(notAdoptable(observed({ adoptable: false, reason: "it mounts the Docker socket" }))).toBe("it mounts the Docker socket");
    expect(notAdoptable(observed({ adoptable: false }))).toBe("Keelson cannot adopt this container.");
  });
  it("counts what the agent found in the file it wrote", () => {
    const issue = (severity: string) => ({ severity, path: "services.legacy", message: "m" });
    expect(adoptOutcome({ project: "shop", service: "legacy", env: "production", issues: [issue("error"), issue("warning"), issue("warning")] })).toEqual({ title: "legacy added to shop", errors: 1, warnings: 2 });
  });
});

describe("the proxy", () => {
  const proxy = (over: Partial<ProxyView> = {}): ProxyView => ({ type: "caddy", admin: "http://127.0.0.1:2019", in_sync: true, generated: "", routes: [], unrouted: [], ...over });

  it("tells in sync, out of sync and not known apart", () => {
    expect(syncView(proxy())).toEqual({ status: PROXY_STATES.inSync });
    expect(syncView(proxy({ in_sync: false }))).toMatchObject({ status: PROXY_STATES.drift, note: expect.any(String) });
    expect(syncView(proxy({ in_sync: undefined, live_error: "connection refused" }))).toEqual({ note: "The live configuration could not be read: connection refused" });
  });
  it("makes a row of each route and counts the ones that do not run", () => {
    const p = proxy({
      routes: [
        { kind: "service", hosts: ["shop.example.com"], service: { project: "shop", service: "web", env: "production" }, target: "127.0.0.1:8080", version: "v2", running: true },
        { kind: "redirect", hosts: ["www.example.com"], target: "https://example.com", running: false },
      ],
    });
    const rows = routeRows(p);
    expect(rows[0]).toMatchObject({ kind: "Service", hosts: ["shop.example.com"], version: "v2", running: PROXY_STATES.routeRunning });
    expect(rows[1]).toMatchObject({ kind: "Redirect", running: PROXY_STATES.routeDown });
    expect(rows[1].service).toBeUndefined();
    expect(new Set(rows.map((r) => r.key)).size).toBe(2);
    expect(routesDown(p)).toBe(1);
  });
  it("says route DNS is planned unless the registry lists it as implemented", () => {
    expect(routeDns(undefined)).toEqual({ tone: "muted", label: "Planned" });
    expect(routeDns([{ family: "route_feature", name: "dns", state: "R", summary: "" }])).toEqual({ tone: "muted", label: "Planned" });
    expect(routeDns([{ family: "route_feature", name: "dns", state: "I", summary: "" }])).toEqual({ tone: "success", label: "Available" });
    expect(routeDns([{ family: "kind", name: "dns", state: "I", summary: "" }])).toEqual({ tone: "muted", label: "Planned" });
  });
});
