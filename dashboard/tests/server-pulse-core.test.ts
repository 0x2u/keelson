import { describe, expect, it } from "vitest";
import type { HostHealth, Traffic } from "@/contract/types";
import { gauges, healthBadge, trafficLine, uptimeText } from "@/lib/server-pulse-core";
import { system } from "./fixtures";

const GB = 1024 ** 3;
const withHost = (host: Record<string, unknown>) => {
  const s = system();
  return { ...s, host: { ...s.host, ...host } };
};

describe("the gauges of a server", () => {
  it("reads load per CPU, memory and disk, and colours each by how full it is", () => {
    const g = gauges(
      withHost({ cpus: 4, load: { one: 1, five: 1, fifteen: 1 }, memory: { total: 8 * GB, available: 1 * GB, swap_total: 0, swap_free: 0 }, disk: { path: "/", total: 100 * GB, free: 40 * GB } }),
    );
    expect(g.map((x) => [x.key, x.percent, x.tone])).toEqual([["load", 25, "success"], ["memory", 88, "warning"], ["disk", 60, "success"]]);
  });

  it("has no gauge for what the agent could not read, and none at all without a system", () => {
    expect(gauges(withHost({ load: undefined, memory: undefined, disk: undefined }))).toEqual([]);
    expect(gauges(undefined)).toEqual([]);
  });

  it("draws the last day from the history when there is one", () => {
    const g = gauges(withHost({ cpus: 2, load: { one: 0.2, five: 0, fifteen: 0 }, memory: undefined, disk: undefined }), {
      cpus: 2,
      step_seconds: 600,
      points: [{ time: "2026-01-01T00:00:00Z", load: 1 }, { time: "2026-01-01T00:10:00Z", load: 4 }, { time: "2026-01-01T00:20:00Z" }] as never,
    });
    expect(g[0].series).toEqual([50, 100]);
  });

  it("says how long the machine has been up", () => {
    expect(uptimeText(withHost({ uptime_seconds: 3 * 86400 + 5 * 3600 }))).toBe("up 3 d 5 h");
    expect(uptimeText(withHost({ uptime_seconds: undefined }))).toBeUndefined();
  });
});

describe("the badge of the machine's own checks", () => {
  const health = (...statuses: HostHealth["checks"][number]["status"][]): HostHealth => ({ checked_at: "2026-01-01T00:00:00Z", checks: statuses.map((status, i) => ({ id: `c${i}`, title: "t", status, detail: "" })) });

  it("counts what is to do, and never counts what the agent could not check", () => {
    expect(healthBadge(health("ok", "unknown"))).toEqual({ tone: "success", text: "Machine checks fine" });
    expect(healthBadge(health("warn", "warn", "unknown"))).toEqual({ tone: "warning", text: "2 to do soon" });
    expect(healthBadge(health("critical", "warn"))).toEqual({ tone: "danger", text: "2 to do, 1 now" });
    expect(healthBadge(undefined)).toBeUndefined();
  });
});

describe("the traffic line", () => {
  const traffic = (over: Partial<Traffic>): Traffic => ({
    source: { access_log: "/var/log/caddy/access.log", reading: true },
    range: "1h",
    step_seconds: 60,
    alert_percent: 5,
    totals: { requests: 600, status_2xx: 590, status_3xx: 0, status_4xx: 0, status_5xx: 10, bytes: 0, error_percent: 1.7, p50_ms: 10, p95_ms: 80, p99_ms: 200 },
    points: Array.from({ length: 60 }, (_, i) => ({ time: `t${i}`, requests: 10, status_2xx: 10, status_3xx: 0, status_4xx: 0, status_5xx: 0, bytes: 0, error_percent: 0, p50_ms: 0, p95_ms: 0, p99_ms: 0 })),
    hosts: [],
    errors: [],
    ...over,
  });

  it("says the rate, the share of errors and the slow tail", () => {
    const line = trafficLine(traffic({}));
    expect(line).toMatchObject({ kind: "traffic", rate: "10 / min", errors: "1.7% errors", tone: "success" });
    expect(line.kind === "traffic" && line.series).toHaveLength(60);
  });

  it("turns red at the server's own threshold", () => {
    expect(trafficLine(traffic({ totals: { ...traffic({}).totals, error_percent: 6 } }))).toMatchObject({ kind: "traffic", tone: "danger" });
  });

  it("says why there is nothing instead of showing zero: no access log is not a quiet site", () => {
    expect(trafficLine(traffic({ source: { reading: false }, points: [] }))).toMatchObject({ kind: "gap", title: "The proxy keeps no access log" });
  });
});
