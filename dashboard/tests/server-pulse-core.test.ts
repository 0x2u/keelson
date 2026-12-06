import { describe, expect, it } from "vitest";
import { gauges, uptimeText } from "@/lib/server-pulse-core";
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
