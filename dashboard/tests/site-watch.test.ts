import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Availability, ProxyRoute, SiteOutcome, SiteReport } from "@/contract/types";
import { SiteState } from "@/components/projects/SiteState";
import { TooltipProvider } from "@/components/ui/overlay";
import { attentionItems } from "@/lib/attention-core";
import type { SiteHost } from "@/lib/site-watch";
import { isNextDoor, sitesOf, withOutages, type SiteCheck } from "@/lib/site-watch-core";
import { meta, project, service, snapshot } from "./fixtures";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-sites-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;
const { createServer, deleteServer } = await import("@/lib/servers");
const { db } = await import("@/lib/db");
const { siteChecks, siteOutages, watchSites } = await import("@/lib/site-watch");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const MIN = 60_000;
const web = { project: "shop", service: "web", env: "production" };
const route = (host: string, over: Partial<ProxyRoute> = {}): ProxyRoute => ({ kind: "service", hosts: [host], service: web, target: "127.0.0.1:1", running: true, ...over });

/** The routes of each server, how a site looks from each place ("here" = the dashboard; up when unsaid), and who answers what. */
let routes: Record<string, ProxyRoute[]>;
let views: Record<string, SiteOutcome>;
let old: Set<string>;
let deaf: Set<string>;
let sent: string[];
let reports: SiteReport[];
let asked: string[];
const host: SiteHost = {
  routes: async (s) => {
    const list = routes[s.name];
    if (!list) throw new Error("no proxy");
    return list;
  },
  visit: async (from, hosts) => {
    const by = from?.name ?? "here";
    if (old.has(by)) throw new Error("404");
    return hosts.map((h) => {
      asked.push(`${by} ${h}`);
      const outcome = views[by] ?? "up";
      return { host: h, outcome, duration_ms: 5, ...(outcome === "up" ? { status: 200 } : outcome === "error" ? { status: 502 } : {}) };
    });
  },
  report: async (by, r) => {
    if (old.has(by.name)) throw new Error("404");
    if (deaf.has(by.name)) return 0;
    reports.push(r);
    sent.push(`${by.name}: ${r.host} ${r.state} ${r.outcome}`);
    return 1;
  },
};
const add = (name: string, url = `https://${name}.example.com:9443`) => createServer({ name, url, token: "t", deploySecret: "s".repeat(32), caCert: "", clientCert: "", clientKey: "" });
const look = (minute: number) => watchSites(host, minute * MIN);
const looks = async (from: number, to: number) => {
  for (let m = from; m <= to; m++) await look(m);
};
const state = () => siteChecks().find((c) => c.host === "shop.example.com");

beforeEach(() => {
  db().exec("DELETE FROM servers");
  routes = {};
  views = {};
  old = new Set();
  deaf = new Set();
  sent = [];
  reports = [];
  asked = [];
});

describe("a site that visitors stop getting", () => {
  it("is told once after three minutes, by its own server, and again when it is back", async () => {
    const atlas = add("atlas");
    add("helios");
    routes.atlas = [route("shop.example.com")];
    await look(10);
    expect(state()).toMatchObject({ outcome: "up", from: "helios", upAt: 10 * MIN, down: false });
    views = { helios: "no_name", here: "no_name" };
    await looks(11, 13);
    expect(sent).toEqual([]);
    await looks(14, 17);
    expect(sent).toEqual(["atlas: shop.example.com unreachable no_name"]);
    expect(reports[0]).toMatchObject({ server: "atlas", service: web, since: new Date(11 * MIN).toISOString() });
    expect(siteOutages(atlas, web)).toEqual([{ start: 11 * MIN, end: null }]);
    views = {};
    await looks(18, 19);
    expect(sent.slice(1)).toEqual(["atlas: shop.example.com recovered up"]);
    expect(siteOutages(atlas, web)).toEqual([{ start: 11 * MIN, end: 18 * MIN }]);
    expect(state()).toMatchObject({ down: false, failingSince: null });
  });

  it("says nothing of a short failure, nor of failures with a long silence between them", async () => {
    add("atlas");
    add("helios");
    routes.atlas = [route("shop.example.com")];
    await look(1);
    views = { helios: "unreachable", here: "unreachable" };
    await looks(2, 4);
    views = {};
    await look(5);
    views = { helios: "unreachable", here: "unreachable" };
    await look(6);
    await look(60); // the dashboard was stopped meanwhile
    expect(sent).toEqual([]);
    expect(state()).toMatchObject({ failingSince: 60 * MIN, down: false });
  });

  it("raises nothing for a site that never worked from outside", async () => {
    add("atlas");
    add("helios");
    routes.atlas = [route("shop.example.com")];
    views = { helios: "private", here: "no_name" };
    await looks(1, 20);
    expect(sent).toEqual([]);
    expect(state()).toMatchObject({ upAt: null, down: false, outcome: "private" });
  });
});

describe("who visits", () => {
  it("a second place must agree that it fails", async () => {
    add("atlas");
    add("helios");
    add("zeus");
    routes.atlas = [route("shop.example.com")];
    await look(1);
    views = { helios: "unreachable" };
    await looks(2, 10);
    expect(sent).toEqual([]);
    expect(state()).toMatchObject({ outcome: "up", from: "zeus" });
  });

  it("this dashboard, next door to the server, does not speak against the server outside", async () => {
    add("atlas", "http://127.0.0.1:7444");
    add("helios");
    routes.atlas = [route("shop.example.com")];
    await look(1);
    views = { helios: "unreachable" }; // a closed port: from the same machine all is well
    await looks(2, 5);
    expect(sent).toEqual(["atlas: shop.example.com unreachable unreachable"]);
    expect(asked).not.toContain("here shop.example.com");
  });

  it("this dashboard does it for a single server, and when the others are too old", async () => {
    add("atlas", "http://127.0.0.1:7444");
    routes.atlas = [route("shop.example.com")];
    await look(1);
    expect(state()).toMatchObject({ outcome: "up", from: null });
    add("helios");
    old.add("helios");
    views = { here: "bad_certificate" };
    await looks(2, 5);
    expect(sent).toEqual(["atlas: shop.example.com unreachable bad_certificate"]);
  });

  it("a resolver that fails where the visit starts is no outage, unless the name fails here too", async () => {
    add("atlas", "http://127.0.0.1:7444");
    add("helios");
    routes.atlas = [route("shop.example.com")];
    await look(1);
    views = { helios: "unresolved" };
    await looks(2, 8);
    expect(sent).toEqual([]);
    expect(state()).toMatchObject({ outcome: "up", checkedAt: MIN });
    views = { helios: "unresolved", here: "no_name" };
    await looks(9, 12);
    expect(sent).toEqual(["atlas: shop.example.com unreachable no_name"]);
  });
});

describe("who tells", () => {
  const outage = async () => {
    routes.atlas = [route("shop.example.com")];
    await look(1);
    views = { helios: "error", here: "error" };
    await looks(2, 8);
  };

  it("another server when the site's own is too old, trying again until one does", async () => {
    add("atlas");
    add("helios");
    old.add("atlas");
    deaf.add("helios");
    await outage();
    expect(sent).toEqual([]);
    deaf.clear();
    await looks(9, 10);
    expect(sent).toEqual(["helios: shop.example.com unreachable error"]);
    expect(reports[0]).toMatchObject({ status: 502, server: "atlas" });
  });

  it("nobody when the site's own server leaves the event out: it is asked once, and the others are not", async () => {
    add("atlas");
    add("helios");
    deaf.add("atlas");
    await outage();
    deaf.clear();
    await look(9);
    views = {};
    await look(10);
    expect(sent).toEqual([]);
    expect(state()?.down).toBe(false);
  });
});

describe("the sites that are visited", () => {
  it("leave out previews, wildcards, addresses, and routes that already say what is wrong", () => {
    const names = sitesOf([
      route("Shop.example.com"),
      route("shop.example.com", { kind: "files" }),
      route("pr-3.example.com", { service: { ...web, env: "pr-3" } }),
      route("*.example.com"),
      route("203.0.113.9"),
      route("localhost"),
      route("down.example.com", { running: false }),
      route("closed.example.com", { closed: "no password" }),
      route("www.example.com", { kind: "redirect", service: undefined }),
    ]);
    expect(names).toEqual([{ host: "shop.example.com", service: web }, { host: "www.example.com", service: null }]);
  });

  it("are forgotten with their route, which ends their outage, and kept while their service is down", async () => {
    const atlas = add("atlas");
    routes.atlas = [route("shop.example.com")];
    await look(1);
    views = { here: "error" };
    await looks(2, 5);
    routes.atlas = [route("shop.example.com", { running: false })];
    await look(6);
    expect(state()?.down).toBe(true);
    routes.atlas = [];
    await look(7);
    expect(siteChecks()).toEqual([]);
    expect(siteOutages(atlas, web)).toEqual([{ start: 2 * MIN, end: 7 * MIN }]);
    expect(sent).toHaveLength(1);
    deleteServer(atlas);
    expect(siteOutages(atlas, web)).toEqual([]);
  });

  it("know a server that shares this machine or its network", () => {
    const near = (url: string, transport: "direct" | "relay" = "direct") => isNextDoor({ url, transport });
    expect([near("http://127.0.0.1:7444"), near("https://host.docker.internal:7443"), near("https://10.0.0.2:7443"), near("https://agent:7443")]).toEqual([true, true, true, true]);
    expect([near("https://203.0.113.9:7443"), near("https://atlas.example.com"), near("", "relay")]).toEqual([false, false, false]);
  });
});

describe("the record of a service with the outages seen from outside", () => {
  const T = Date.parse("2026-11-20T12:00:00Z");
  const at = (minute: number) => T + minute * MIN;
  const iso = (minute: number) => new Date(at(minute)).toISOString();
  const day = (over: Partial<Availability> = {}): Availability => ({ from: iso(0), to: iso(1000), since: iso(0), covered_seconds: 60_000, down_seconds: 600, uptime_percent: 99, incidents: [{ start: iso(100), end: iso(110), duration_seconds: 600 }], ...over });

  it("counts what overlaps once", () => {
    const a = withOutages(day(), [{ start: at(105), end: at(120) }, { start: at(200), end: at(210) }], at(1000));
    expect(a.incidents.map((i) => [i.start, i.end])).toEqual([[iso(200), iso(210)], [iso(100), iso(120)]]);
    expect(a.down_seconds).toBe(1800);
    expect(a.uptime_percent).toBeCloseTo(97);
  });

  it("keeps an outage that lasts open, and ignores one before the agent watched", () => {
    const a = withOutages(day(), [{ start: at(-60), end: at(-30) }, { start: at(990), end: null }], at(1000));
    expect(a.incidents.map((i) => i.end)).toEqual([null, iso(110)]);
    expect(a.down_seconds).toBe(1200);
    const unwatched = day({ since: null, uptime_percent: null });
    expect(withOutages(unwatched, [{ start: at(1), end: null }], at(1000))).toBe(unwatched);
  });
});

describe("what the pages say", () => {
  const check = (over: Partial<SiteCheck> = {}): SiteCheck => ({ serverId: "s1", host: "shop.example.com", service: web, outcome: "error", status: 502, durationMs: 5, from: "helios", upAt: 1, failingSince: 2, down: true, checkedAt: 3, ...over });
  const items = (c: SiteCheck, over: Parameters<typeof service>[0] = {}) => attentionItems([snapshot({ projects: [project({ services: [service({ ...web, ...over })] })] })], Date.now(), { refused: [], builds: [], sites: [c] }).filter((i) => i.kind === "site");

  it("an outage needs attention, once: not when the service itself is down or stopped, nor on another server", () => {
    expect(items(check())).toMatchObject([{ severity: "critical", subject: "shop.example.com", message: "Visitors cannot reach shop.example.com: it answers with an error (HTTP 502)" }]);
    expect(items(check(), { state: "down" })).toEqual([]);
    expect(items(check(), { state: "stopped" })).toEqual([]);
    expect(items(check({ down: false }))).toEqual([]);
    expect(items(check({ serverId: "s2" }))).toEqual([]);
    expect(meta).toBeDefined();
  });

  it("the routes say it in words", () => {
    const html = (c: SiteCheck | undefined) => renderToStaticMarkup(createElement(TooltipProvider, null, createElement(SiteState, { check: c })));
    expect(html(undefined)).toBe("");
    expect(html(check({ outcome: "up", down: false }))).toMatch(/Visitors reach it.*from helios/);
    expect(html(check())).toContain("Down for visitors");
    expect(html(check({ down: false }))).toContain("Checking again");
    expect(html(check({ down: false, upAt: null, outcome: "private", from: null }))).toMatch(/Not reached from outside.*this dashboard/);
  });
});
