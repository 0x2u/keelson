import { describe, expect, it } from "vitest";
import type { ServiceView } from "@/contract/types";
import { emptySnapshot, type ServerSnapshot } from "@/lib/fleet-cache-core";
import { EVERYTHING, MAX_LOGS, MAX_WIDGETS, defaultBoard, isList, logSources, moved, parseBoard, resized, seenSites, subjectOf, subjects, type Widget } from "@/lib/monitoring-core";
import type { SiteCheck } from "@/lib/site-watch-core";

const service = (name: string, over: Partial<ServiceView> = {}) => ({ project: "shop", service: name, env: "production", kind: "container", enabled: true, hosts: [], version: "v1", state: "live", ...over }) as unknown as ServiceView;

function snapshot(id: string, services: ServiceView[]): ServerSnapshot {
  const s = emptySnapshot({ id, name: id.toUpperCase(), transport: "direct", serves: true } as unknown as ServerSnapshot["server"]);
  return { ...s, proxy: { type: "caddy" } as ServerSnapshot["proxy"], projects: [{ name: "shop", services }] as unknown as ServerSnapshot["projects"] };
}

describe("what panels can be about", () => {
  const fleet = [snapshot("s1", [service("web", { hosts: ["shop.test"] }), service("worker"), service("files", { kind: "static", hosts: ["f.test"] }), service("db", { kind: "database" }), service("off", { enabled: false }), service("away", { server: "s2", hosts: ["a.test"] })])];
  const lists = ["services", "sites", "alarms", "logs", "deployments", "failures"];

  it("is everything, the servers, then the services with what there is of each", () => {
    expect(subjects(fleet, false).map((s) => [s.service ?? s.label, s.metrics])).toEqual([
      ["Everything", lists],
      ["S1", ["load", "memory", "disk", "requests", "errors", "latency", ...lists]],
      ["shop/web@production", ["logs", "requests", "errors", "latency", "failures", "service_cpu", "service_memory"]],
      ["shop/worker@production", ["logs", "service_cpu", "service_memory"]],
      ["shop/files@production", ["requests", "errors", "latency", "failures"]],
    ]);
  });

  it("lists the jobs and the backups once there are some", () => {
    const db = service("db", { kind: "database", database: { backups: {} } as ServiceView["database"] });
    expect(subjects([snapshot("s1", [db])], false)[0].metrics).toEqual(["services", "alarms", "deployments", "jobs"]);
  });

  it("has no traffic of a server without a proxy, and nothing to offer without a server", () => {
    expect(subjects([{ ...fleet[0], proxy: undefined, projects: [] }], false).map((s) => s.metrics)).toEqual([["alarms"], ["load", "memory", "disk", "alarms"]]);
    expect(subjects([], false)).toEqual([]);
  });

  it("is no machine for an account held to some projects, whose charts are those of its services", () => {
    // Such an account is not told of the proxy (lib/visible-core).
    const all = subjects([{ ...fleet[0], proxy: undefined }], true);
    expect(all.filter((s) => s.server !== EVERYTHING).every((s) => s.service !== undefined)).toBe(true);
    expect(all[0].metrics).toEqual(lists);
    expect(defaultBoard(all).filter((w) => !isList(w.metric))).toHaveLength(10);
    // A chart of the machine kept from when the account saw everything draws nothing.
    expect(subjectOf({ server: "s1" }, all)).toBeUndefined();
  });

  it("starts with the lists of everything, then the charts of the servers, bounded on a large fleet", () => {
    const board = defaultBoard(subjects(fleet, false));
    expect(board.map((w) => w.metric)).toEqual([...lists, "load", "memory", "disk", "requests", "errors", "latency"]);
    expect(parseBoard(board)).toEqual(board);
    // Without a site, the wide log still starts a row.
    expect(defaultBoard(subjects([snapshot("s1", [service("worker")])], true)).slice(0, 4).map((w) => w.metric)).toEqual(["services", "alarms", "deployments", "logs"]);
    const large = defaultBoard(subjects(Array.from({ length: 30 }, (_, i) => snapshot(`s${i}`, [service("web", { hosts: ["w.test"] })])), false));
    expect(large).toHaveLength(6 + 24);
    expect(parseBoard(large)).toEqual(large);
  });

  it("follows the logs of what runs, of a bounded number of services per server", () => {
    const quiet = [service("stopped", { state: "stopped" }), service("never", { version: undefined }), service("db", { kind: "database" }), service("built", { build_only: true })];
    const s1 = snapshot("s1", [service("web", { hosts: ["shop.example"] }), service("web", { env: "staging" }), ...quiet]);
    const s2 = snapshot("s2", Array.from({ length: 20 }, (_, i) => service(`w${i}`)));
    expect(logSources([s1], undefined)).toEqual({
      sources: [
        { key: "s1|shop/web@production", server: "s1", ref: "shop/web@production", label: "shop/web", visits: true },
        { key: "s1|shop/web@staging", server: "s1", ref: "shop/web@staging", label: "shop/web@staging", visits: false },
      ],
      of: 2,
    });
    expect([logSources([s1, s2]).sources.length, logSources([s1, s2]).of, logSources([s1, s2], "s1").of]).toEqual([18, 22, 2]);
  });

  it("shows an account the sites it may see", () => {
    const site = (serverId: string, host: string, project: string | null) => ({ serverId, host, service: project && { project, service: "web", env: "production" } }) as unknown as SiteCheck;
    const sites = [site("s1", "a", "shop"), site("s1", "b", "other"), site("s1", "c", null), site("s9", "d", "shop")];
    expect(seenSites(sites, fleet, false).map((s) => s.host)).toEqual(["a", "b", "c"]);
    expect(seenSites(sites, fleet, true).map((s) => s.host)).toEqual(["a"]);
  });
});

describe("a page from the browser", () => {
  const ok: Widget = { metric: "load", server: "s1" };
  const log = (i: number): Widget => ({ metric: "logs", server: "s1", service: `shop/w${i}@production` });

  it("keeps the known fields, and the same panel once", () => {
    expect(parseBoard([{ ...ok, size: 3, extra: 1 }, ok, { metric: "alarms", server: EVERYTHING }])).toEqual([
      { ...ok, size: 3 },
      { metric: "alarms", server: EVERYTHING },
    ]);
    expect(parseBoard([])).toEqual([]);
  });

  it("refuses what is not one, or too much", () => {
    const bad: unknown[] = [null, {}, [null], [{ metric: "toString", server: "s1" }], [{ metric: "load" }], [{ ...ok, size: 4 }], [{ metric: "requests", server: "s1", service: 3 }], Array(MAX_WIDGETS + 1).fill(ok), Array.from({ length: MAX_LOGS + 1 }, (_, i) => log(i))];
    for (const v of bad) expect(parseBoard(v), JSON.stringify(v)?.slice(0, 80)).toBeNull();
    expect(parseBoard(Array.from({ length: MAX_LOGS }, (_, i) => log(i)))).toHaveLength(MAX_LOGS);
  });
});

it("widens a panel column by column, then makes it narrow again", () => {
  const w: Widget = { metric: "load", server: "s1" };
  expect([resized(w), resized(resized(w)), resized(resized(resized(w)))]).toEqual([{ ...w, size: 2 }, { ...w, size: 3 }, w]);
});

it("moves a panel to a place, and keeps the order of the others", () => {
  const board = ["a", "b", "c", "d"].map((server): Widget => ({ metric: "load", server }));
  const order = (from: number, to: number) => moved(board, from, to).map((w) => w.server).join("");
  expect([order(0, 2), order(3, 1), order(0, -1), order(1, 9)]).toEqual(["bcad", "adbc", "abcd", "acdb"]);
});
