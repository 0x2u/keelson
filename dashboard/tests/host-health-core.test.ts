import { describe, expect, it } from "vitest";
import type { HostHealth } from "@/contract/types";
import { checkView, healthSummary, sortedChecks } from "@/lib/host-health-core";

const health = (...statuses: HostHealth["checks"][number]["status"][]): HostHealth => ({
  checked_at: "2026-01-01T00:00:00Z",
  checks: statuses.map((status, i) => ({ id: `c${i}`, title: `Check ${i}`, status, detail: "" })),
});

describe("host health", () => {
  it("shows a check that cannot be made as such, never as fine", () => {
    expect(checkView("unknown")).toEqual({ tone: "muted", label: "Cannot tell" });
    expect(checkView("ok").tone).toBe("success");
    expect(checkView("critical").tone).toBe("danger");
  });

  it("puts the worst first and keeps the agent's order inside a level", () => {
    expect(sortedChecks(health("ok", "warn", "unknown", "critical", "warn")).map((c) => c.id)).toEqual(["c3", "c1", "c4", "c2", "c0"]);
  });

  it("counts what is not fine in one line", () => {
    expect(healthSummary(health("ok", "ok"))).toBe("Everything the agent can see is fine.");
    expect(healthSummary(health("critical", "warn", "warn", "unknown"))).toBe("1 to do now, 2 to do soon, 1 the agent cannot check.");
  });
});
