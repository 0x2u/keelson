import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DeploymentSummary } from "@/contract/types";
import { attentionItems } from "@/lib/attention-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { serverRows } from "@/lib/servers-view-core";
import { HOUR, NOW, ago, deployment, info, meta, project, service, snapshot, system } from "./fixtures";

const { ServersList } = await import("@/components/servers/ServersList");

const GIB = 1024 ** 3;

const dep = (over: Partial<DeploymentSummary> = {}): DeploymentSummary => deployment({ id: "d1", started_at: ago(HOUR), finished_at: ago(HOUR), created_at: ago(HOUR), ...over });

const ok = (id: string, name: string, over: Partial<ServerSnapshot> = {}): ServerSnapshot =>
  snapshot({
    server: meta({ id, name, url: `https://${name}:8443` }),
    info: info({ version: "1.4.0" }),
    deployments: [dep()],
    ...over,
  });
const down = (id: string, name: string, over: Partial<ServerSnapshot> = {}): ServerSnapshot => ({
  ...snapshot({ server: meta({ id, name, url: `https://${name}:8443` }) }),
  reach: "down",
  error: "connect ECONNREFUSED",
  lastSeen: null,
  info: undefined,
  system: undefined,
  projects: [],
  deployments: [],
  ...over,
});

const rowsOf = (servers: ServerSnapshot[], bundled: string | null = "1.4.0") => serverRows(servers, attentionItems(servers, NOW), bundled);
const render = (servers: ServerSnapshot[]) => renderToStaticMarkup(createElement(ServersList, { rows: rowsOf(servers) }));

describe("the rows of the servers page", () => {
  it("counts services and running containers, finds the last deployment and the disk of a server that is fine", () => {
    const [row] = rowsOf([
      ok("s1", "alpha", {
        projects: [project({ services: [service(), service({ service: "worker" })] })],
        deployments: [dep({ id: "new", service: "blog", status: "failed" }), dep({ id: "old", started_at: ago(5 * HOUR) })],
      }),
    ]);
    expect(row).toMatchObject({ id: "s1", reach: "up", services: 2, containers: { running: 1, total: 1 }, lastDeployment: { id: "new", project: "shop", service: "blog", status: "failed" } });
    expect(row.disk).toMatchObject({ free: 60 * GIB, total: 100 * GIB, tone: "success" });
  });

  it("tells a server that is fine from one that needs attention, with the most urgent line", () => {
    const broken = project({ services: [service({ state: "down", state_reason: "exited (1)" })] });
    const rows = rowsOf([ok("s1", "alpha"), ok("s2", "beta", { projects: [broken] })]);
    expect(rows.map((r) => r.name)).toEqual(["beta", "alpha"]);
    expect(rows[0].verdict).toMatchObject({ tone: "danger", count: 1 });
    expect(rows[0].servicesDown).toBe(1);
    expect(rows[1].verdict).toMatchObject({ tone: "success", count: 0 });
    expect(rows[1].servicesDown).toBe(0);
  });

  it("puts unreachable servers first and leaves what it cannot know undefined, never zero", () => {
    const rows = rowsOf([ok("s1", "alpha"), down("s2", "zeta")]);
    expect(rows[0]).toMatchObject({ id: "s2", reach: "down", reason: "connect ECONNREFUSED", lastSeen: null, verdict: { tone: "danger", label: "Unreachable" } });
    expect(rows[0].services).toBeUndefined();
    expect(rows[0].containers).toBeUndefined();
    expect(rows[0].lastDeployment).toBeUndefined();
    expect(rows[0].disk).toBeUndefined();
  });

  it("does not show what a server that stopped answering last said as if it were current", () => {
    const [row] = rowsOf([ok("s1", "alpha", { reach: "down", error: "timed out" })]);
    expect(row.disk).toBeUndefined();
    expect(row.memory).toBeUndefined();
    expect(row.services).toBeUndefined();
  });

  it("says a server that has not answered yet is connecting, not unreachable", () => {
    const [row] = rowsOf([ok("s1", "alpha", { reach: "loading" })]);
    expect(row.verdict).toEqual({ tone: "muted", label: "Connecting", count: 0 });
  });

  it("offers an agent update when it is behind the bundled one, and says so when it is ahead instead of offering a downgrade", () => {
    const version = (v: string) => ok("s1", "alpha", { info: info({ version: v }) });
    expect(rowsOf([version("1.3.0")], "1.4.0")[0]).toMatchObject({ updateAvailable: true, newerThanDashboard: false });
    expect(rowsOf([version("1.4.0")], "1.4.0")[0]).toMatchObject({ updateAvailable: false, newerThanDashboard: false });
    expect(rowsOf([version("1.5.0")], "1.4.0")[0]).toMatchObject({ updateAvailable: false, newerThanDashboard: true });
    expect(rowsOf([version("1.3.0")], null)[0]).toMatchObject({ updateAvailable: false, newerThanDashboard: false });
    // builds named by a hash have no order: the update is offered
    expect(rowsOf([version("abc1234")], "def5678")[0]).toMatchObject({ updateAvailable: true, newerThanDashboard: false });
  });

  it("lists an agent that is ahead of the dashboard as such, with no update link", () => {
    const behind = render([ok("s1", "alpha", { info: info({ version: "1.3.0" }) })]);
    expect(behind).toContain("Update available");
    expect(behind).toContain('href="/servers/s1/update"');
    const ahead = render([ok("s1", "alpha", { info: info({ version: "1.5.0" }) })]);
    expect(ahead).toContain("Newer than this dashboard");
    expect(ahead).not.toContain("Update available");
    expect(ahead).not.toContain("/servers/s1/update");
  });

  it("flags a disk that is nearly full and reports the build queue", () => {
    const [row] = rowsOf([ok("s1", "alpha", { system: system({ disk: { path: "/", total: 100 * GIB, free: 3 * GIB } }) })]);
    expect(row.disk?.tone).toBe("danger");
    expect(row.build).toEqual({ running: 0, queued: 0, parallel: 1 });
  });
});

describe("the servers page", () => {
  it("lists a healthy server with its status, agent version, services count and last answer, and links to it", () => {
    const html = render([ok("s1", "alpha")]);
    expect(html).toContain('href="/servers/s1"');
    expect(html).toContain("alpha");
    expect(html).toContain("Online");
    expect(html).toContain("1.4.0");
    expect(html).toMatch(/tabular md:block">1<\/div>/);
    expect(html).toContain("Answering now");
    expect(html).not.toContain("Can&#x27;t tell");
  });

  it("keeps the state a word and says how many services are down under it, with no attention headline", () => {
    const html = render([ok("s1", "alpha", { projects: [project({ services: [service({ state: "down", state_reason: "exited (1)" })] })] })]);
    expect(html).toContain("Online");
    expect(html).toContain("1 service down");
    expect(html).not.toContain("needs attention");
  });

  it("shows an unreachable server as unreachable with why, and every number it cannot know as can't tell, never 0", () => {
    const html = render([down("s2", "zeta")]);
    expect(html).toContain("Unreachable");
    expect(html).toContain("connect ECONNREFUSED");
    expect(html).toContain("Never answered");
    expect((html.match(/Can&#x27;t tell/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("shows a read-only agent as such", () => {
    expect(render([ok("s1", "alpha", { info: info({ read_only: true }) })])).toContain("Read-only");
  });

  it("explains an empty fleet and offers to add the first server", () => {
    const html = render([]);
    expect(html).toContain('data-slot="empty-state"');
    expect(html).toContain('href="/servers/new"');
  });
});

describe("a machine that connects out", () => {
  const machine = (over: Partial<ServerSnapshot> = {}) => ok("m1", "marc-mac", { server: meta({ id: "m1", name: "marc-mac", url: "", transport: "relay", serves: false }), projects: [], ...over });

  it("is listed as connecting to Keelson, with no address", () => {
    const out = render([machine()]);
    expect(out).toContain("Connects to Keelson");
    expect(out).not.toContain("https://");
    expect(rowsOf([machine()])[0]).toMatchObject({ machine: true, reach: "up", verdict: { count: 0 } });
  });

  it("is a server that runs services when its agent was installed as one: an incident when it is not connected, updated from the dashboard's page", () => {
    const server = (over: Partial<ServerSnapshot> = {}) => ok("r1", "vps-relay", { server: meta({ id: "r1", name: "vps-relay", url: "", transport: "relay", serves: true }), info: info({ version: "1.3.0" }), ...over });
    const [connected] = rowsOf([server()]);
    expect(connected).toMatchObject({ relay: true, machine: false, reach: "up", updateAvailable: true });
    const rows = rowsOf([server({ reach: "down", error: "cannot reach the agent: the agent on this server is not connected to the dashboard", lastSeen: NOW - HOUR }), ok("s2", "prod")]);
    expect(rows[0]).toMatchObject({ name: "vps-relay", relay: true, machine: false, verdict: { tone: "danger", label: "Unreachable" } });
    const out = render([server({ reach: "down", lastSeen: NOW - HOUR })]);
    expect(out).toContain("Unreachable");
    expect(out).toContain("Connects to Keelson");
    expect(out).not.toContain("builds images");
    expect(out).toContain("Last seen");
  });

  it("is Offline and last seen when it is not connected, never an incident that outranks a real one", () => {
    const rows = rowsOf([machine({ reach: "down", error: "cannot reach the agent: the agent on this server is not connected to the dashboard", lastSeen: NOW - HOUR }), down("s2", "prod")]);
    expect(rows.map((r) => r.name)).toEqual(["prod", "marc-mac"]);
    expect(rows[1].verdict).toEqual({ tone: "muted", label: "Offline", count: 0 });
    const out = render([machine({ reach: "down", lastSeen: NOW - HOUR })]);
    expect(out).toContain("Offline");
    expect(out).toContain("Last seen");
    expect(out).not.toContain("Unreachable");
  });
});
