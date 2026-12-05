import { describe, expect, it } from "vitest";
import type { Traffic } from "@/contract/types";
import { compactCount, errorTone, formatMs, parseTrafficRange, perMinute, trafficGap } from "@/lib/traffic-core";

const traffic = (over: Partial<Traffic> = {}): Traffic => ({
  source: { access_log: "/var/log/caddy/access.log", reading: true },
  range: "24h",
  step_seconds: 300,
  alert_percent: 5,
  totals: { requests: 0, status_2xx: 0, status_3xx: 0, status_4xx: 0, status_5xx: 0, bytes: 0, error_percent: 0, p50_ms: 0, p95_ms: 0, p99_ms: 0 },
  points: [],
  hosts: [],
  errors: [],
  ...over,
});

describe("traffic as the pages show it", () => {
  it("reads a range from the address, 24h for anything else", () => {
    expect(parseTrafficRange("1h")).toBe("1h");
    expect(parseTrafficRange(["7d", "1h"])).toBe("24h");
    expect(parseTrafficRange("2d")).toBe("24h");
  });

  it("gives requests per minute whatever the width of a point", () => {
    expect(perMinute(600, 300)).toBe(120);
    expect(perMinute(600, 3600)).toBe(10);
  });

  it("writes counts and latencies short, and a dash for a latency of nothing", () => {
    expect([compactCount(2.46), compactCount(103.4), compactCount(950), compactCount(9_540), compactCount(12_400), compactCount(1_250_000)]).toEqual(["2.5", "103", "950", "9.5k", "12k", "1.3M"]);
    expect([formatMs(4.2), formatMs(1430), formatMs(0, 0)]).toEqual(["4 ms", "1.4 s", "–"]);
  });

  it("judges an error rate against the server's threshold", () => {
    expect(errorTone({ requests: 100, error_percent: 6 }, 5)).toBe("danger");
    expect(errorTone({ requests: 100, error_percent: 3 }, 5)).toBe("warning");
    expect(errorTone({ requests: 100, error_percent: 0.4 }, 5)).toBe("success");
    expect(errorTone({ requests: 0, error_percent: 0 }, 5)).toBe("muted");
  });

  it("says why there is nothing to show: no access log, a log that cannot be read, or no request yet", () => {
    expect(trafficGap(traffic({ source: { reading: false } }))?.title).toBe("The proxy keeps no access log");
    expect(trafficGap(traffic({ source: { access_log: "/var/log/caddy/access.log", reading: false, error: "permission denied" } }))?.text).toBe("/var/log/caddy/access.log: permission denied.");
    expect(trafficGap(traffic())?.title).toBe("No request yet");
    expect(trafficGap(traffic({ points: [{ time: "2026-12-05T12:00:00Z", ...traffic().totals }] }))).toBeUndefined();
  });
});
