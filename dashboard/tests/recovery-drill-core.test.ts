import { describe, expect, it } from "vitest";
import type { RecoveryDrill } from "@/contract/types";
import { drillRows, drillSummary, drillTime, lasted } from "@/lib/recovery-drill-core";

const of = (service: string) => ({ project: "shop", service, env: "production" });
const over = (lines: RecoveryDrill["lines"]): RecoveryDrill => ({ running: false, ready: false, started_at: "2026-12-26T10:00:00Z", ended_at: "2026-12-26T10:01:00Z", lines });

describe("the recovery drill", () => {
  const drill = over([
    { kind: "server", state: "ready", detail: "Projects: 2, secrets: 5.", backup_at: "2026-12-26T04:00:00Z", seconds: 0.4 },
    { kind: "data", service: of("db"), state: "ready", detail: "Restored.", backup_at: "2026-12-26T03:00:00Z", seconds: 90 },
    { kind: "data", service: of("files"), state: "lost", detail: "this key cannot decrypt the backup", backup_at: "2026-12-26T03:00:00Z", seconds: 7 },
    { kind: "image", service: of("web"), state: "ready", detail: "x" },
    { kind: "image", service: of("api"), state: "ready", detail: "x" },
    { kind: "image", service: of("old"), state: "doubt", detail: "gone" },
  ]);

  it("shows what would be lost first, and folds the images that are there", () => {
    expect(drillRows(drill).map((r) => [r.title, r.view.label])).toEqual([
      ["shop/files", "Lost"],
      ["The image of shop/old", "To check"],
      ["The configuration and the secrets", "Comes back"],
      ["shop/db", "Comes back"],
      ["The images of 2 services", "Comes back"],
    ]);
    // A copy that does not open has no age worth saying.
    expect(drillRows(drill)[0]).toMatchObject({ detail: "This key cannot decrypt the backup" });
    expect(drillRows(drill)[0].backupAt).toBeUndefined();
  });

  it("says in one badge how it went", () => {
    expect(drillSummary({ running: false, ready: false, lines: [] }).label).toBe("Never tried");
    expect(drillSummary({ running: true, ready: false, started_at: "2026-12-26T10:00:00Z", lines: [] }).label).toBe("Running");
    expect(drillSummary(drill).label).toBe("1 would be lost");
    expect(drillSummary(over(drill.lines.filter((l) => l.state !== "lost"))).tone).toBe("warning");
    expect(drillSummary(over(drill.lines.filter((l) => l.state === "ready"))).label).toBe("Ready");
  });

  it("counts the time of what came back only", () => {
    expect(drillTime(drill)).toBe("1 min 30 s");
    expect(drillTime(over([]))).toBeNull();
    expect([0.2, 59.6, 120].map(lasted)).toEqual(["1 s", "1 min", "2 min"]);
  });
});
