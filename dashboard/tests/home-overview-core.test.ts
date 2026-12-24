import { describe, expect, it } from "vitest";
import type { Traffic } from "@/contract/types";
import { fleetTraffic, serviceRows, type ServerTraffic } from "@/lib/home-overview-core";
import { HOUR, NOW, ago, project, service, snapshot } from "./fixtures";

const totals = (requests: number, s5xx = 0, p95 = 50) => ({ requests, status_2xx: requests - s5xx, status_3xx: 0, status_4xx: 0, status_5xx: s5xx, bytes: 0, error_percent: requests ? (s5xx * 100) / requests : 0, p50_ms: p95 / 5, p95_ms: p95, p99_ms: p95 * 2 });
const point = (agoMs: number, requests: number, s5xx = 0, p95 = 50) => ({ time: ago(agoMs), ...totals(requests, s5xx, p95) });
const traffic = (over: Partial<Traffic> = {}): Traffic => ({
  source: { access_log: "/var/log/caddy/access.log", reading: true },
  range: "24h",
  step_seconds: 600,
  alert_percent: 5,
  totals: totals(0),
  points: [],
  hosts: [],
  errors: [],
  ...over,
});
const at = (id: string, t?: Traffic): ServerTraffic => ({ server: { id, name: id }, traffic: t });

describe("the fleet's traffic", () => {
  it("adds the proxies together hour by hour, and keeps the slowest p95 rather than inventing a fleet percentile", () => {
    const a = traffic({ totals: totals(300, 3, 80), points: [point(10 * 60_000, 100, 3, 80), point(2 * HOUR + 60_000, 200, 0, 40)] });
    const b = traffic({ totals: totals(100, 0, 120), points: [point(10 * 60_000, 100, 0, 120)] });
    const f = fleetTraffic([at("s1", a), at("s2", b)], NOW)!;
    expect(f).toMatchObject({ requests: 400, errors: 3, p95: 120, reading: 2, silent: [] });
    expect(f.errorPercent).toBeCloseTo(0.75);
    expect(f.hours).toHaveLength(24);
    expect(f.hours.at(-2)).toMatchObject({ requests: 200, errors: 3, p95: 120 }); // 11:50, in the hour before noon
    expect(f.hours.reduce((n, h) => n + h.requests, 0)).toBe(400);
  });

  it("judges each hour by the server's own alert level: a few errors do not make it a bad hour", () => {
    const t = traffic({ points: [point(10 * 60_000, 100, 1), point(HOUR + 10 * 60_000, 100, 3), point(2 * HOUR + 10 * 60_000, 100, 6)] });
    const tones = fleetTraffic([at("s1", t)], NOW)!.hours.map((h) => h.tone);
    expect(tones.slice(-5)).toEqual(["muted", "danger", "warning", "success", "muted"]);
  });

  it("names the servers whose proxy keeps no log instead of counting them as quiet", () => {
    const f = fleetTraffic([at("s1", traffic({ totals: totals(10), points: [point(60_000, 10)] })), at("s2", traffic({ source: { reading: false } }))], NOW)!;
    expect(f).toMatchObject({ requests: 10, reading: 1, silent: [{ id: "s2", name: "s2" }] });
    expect(fleetTraffic([at("s1")], NOW)).toBeNull();
  });

  it("turns red at the threshold of the servers", () => {
    expect(fleetTraffic([at("s1", traffic({ totals: totals(100, 6) }))], NOW)!.tone).toBe("danger");
  });
});

describe("the applications", () => {
  const web = service({ project: "shop", service: "web", hosts: ["shop.example"], version: "v2" });
  const api = service({ project: "shop", service: "api", hosts: ["api.shop.example"], version: "v7" });
  const db = service({ project: "shop", service: "db", kind: "database" });
  const s1 = snapshot({ projects: [project({ services: [web, api, db] })] });
  const ref = { project: "shop", service: "web", env: "production" };

  it("lists what visitors get, not jobs or databases, the busiest first, with the traffic of the hosts that route to each", () => {
    const t = traffic({ hosts: [{ host: "shop.example", service: ref, totals: totals(90, 9, 300), points: [point(60_000, 90, 9, 300)] }, { host: "www.shop.example", service: ref, totals: totals(10), points: [point(60_000, 10)] }] });
    const rows = serviceRows([s1], [at(s1.server.id, t)], NOW);
    expect(rows.map((r) => r.ref.service)).toEqual(["web", "api"]);
    expect(rows[0].traffic).toMatchObject({ requests: 100, errors: 9, p95: 300, tone: "danger" });
    expect(rows[1].traffic).toMatchObject({ requests: 0 });
  });

  it("puts what is not fine first, with why, whatever its traffic", () => {
    const down = service({ project: "shop", service: "api", state: "down", state_reason: "connection refused\\nmore", hosts: [] });
    const rows = serviceRows([snapshot({ projects: [project({ services: [web, down] })] })], undefined, NOW);
    expect(rows[0]).toMatchObject({ ref: { service: "api" }, problem: true });
    expect(rows[0].cause).toContain("connection refused");
    expect(rows[1].traffic).toBeUndefined();
  });

  it("shows what a server that does not answer last said, as not answering", () => {
    const rows = serviceRows([snapshot({ reach: "down", projects: [project({ services: [web] })] })], undefined, NOW);
    expect(rows[0].view).toEqual({ tone: "muted", label: "Not answering" });
    expect(rows[0].problem).toBe(false);
  });
});
