import { describe, expect, it } from "vitest";
import type { ServiceView } from "@/contract/types";
import { emptySnapshot, type ServerSnapshot } from "@/lib/fleet-cache-core";
import { MAX_WIDGETS, defaultBoard, moved, parseBoard, subjectOf, subjects, type Widget } from "@/lib/monitoring-core";

const service = (name: string, over: Partial<ServiceView> = {}) => ({ project: "shop", service: name, env: "production", kind: "container", enabled: true, hosts: [], ...over }) as unknown as ServiceView;

function snapshot(id: string, services: ServiceView[]): ServerSnapshot {
  const s = emptySnapshot({ id, name: id.toUpperCase(), transport: "direct", serves: true } as unknown as ServerSnapshot["server"]);
  return { ...s, proxy: { type: "caddy" } as ServerSnapshot["proxy"], projects: [{ name: "shop", services }] as unknown as ServerSnapshot["projects"] };
}

describe("what charts can be about", () => {
  const fleet = [snapshot("s1", [service("web", { hosts: ["shop.test"] }), service("worker"), service("files", { kind: "static", hosts: ["f.test"] }), service("db", { kind: "database" }), service("off", { enabled: false }), service("away", { server: "s2", hosts: ["a.test"] })])];

  it("is the servers, then the services with what is measured of each", () => {
    expect(subjects(fleet, false).map((s) => [s.service ?? s.label, s.metrics.length])).toEqual([
      ["S1", 6],
      ["shop/web@production", 5],
      ["shop/worker@production", 2],
      ["shop/files@production", 3],
    ]);
  });

  it("has no traffic of a server without a proxy", () => {
    expect(subjects([{ ...fleet[0], proxy: undefined, projects: [] }], false).map((s) => s.metrics)).toEqual([["load", "memory", "disk"]]);
  });

  it("is no machine for an account held to some projects, whose page starts with its services", () => {
    const all = subjects(fleet, true);
    expect(all.every((s) => s.service !== undefined)).toBe(true);
    expect(defaultBoard(all)).toHaveLength(10);
    // A chart of the machine kept from when the account saw everything draws nothing.
    expect(subjectOf({ server: "s1" }, all)).toBeUndefined();
  });

  it("starts with the servers, and is bounded on a large fleet", () => {
    expect(defaultBoard(subjects(fleet, false)).map((w) => w.metric)).toEqual(["load", "memory", "disk", "requests", "errors", "latency"]);
    expect(defaultBoard(subjects(Array.from({ length: 30 }, (_, i) => snapshot(`s${i}`, [])), false))).toHaveLength(24);
  });
});

describe("a page from the browser", () => {
  const ok: Widget = { metric: "load", server: "s1" };

  it("keeps the known fields, and the same chart once", () => {
    expect(parseBoard([{ ...ok, wide: true, extra: 1 }, ok, { metric: "requests", server: "s1", service: "shop/web@production", wide: false }])).toEqual([
      { ...ok, wide: true },
      { metric: "requests", server: "s1", service: "shop/web@production" },
    ]);
    expect(parseBoard([])).toEqual([]);
  });

  it("refuses what is not one", () => {
    const bad: unknown[] = [null, {}, [null], [{ metric: "toString", server: "s1" }], [{ metric: "load" }], [{ metric: "load", server: "s1", service: "a/b@c" }], [{ metric: "service_cpu", server: "s1" }], [{ metric: "requests", server: "s1", service: 3 }], Array(MAX_WIDGETS + 1).fill(ok)];
    for (const v of bad) expect(parseBoard(v), JSON.stringify(v)?.slice(0, 80)).toBeNull();
  });
});

it("moves a chart to a place, and keeps the order of the others", () => {
  const board = ["a", "b", "c", "d"].map((server): Widget => ({ metric: "load", server }));
  const order = (from: number, to: number) => moved(board, from, to).map((w) => w.server).join("");
  expect([order(0, 2), order(3, 1), order(0, -1), order(1, 9)]).toEqual(["bcad", "adbc", "abcd", "acdb"]);
});
