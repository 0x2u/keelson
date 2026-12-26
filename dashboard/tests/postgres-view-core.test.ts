import { describe, expect, it } from "vitest";
import type { PostgresUpgrade } from "@/contract/types";
import { durationText, previousText, runningUpgrade, upgradeResult, upgradeStep } from "@/lib/postgres-view-core";

const upgrade = (over: Partial<PostgresUpgrade>): PostgresUpgrade => ({ from: 16, to: 18, phase: "trying", started_at: "2026-12-26T10:00:00Z", ...over });
const ended = "2026-12-26T10:05:00Z";

describe("a running upgrade", () => {
  it("runs until it has an end", () => {
    expect(runningUpgrade({ upgrade: upgrade({}) })).toBeDefined();
    expect(runningUpgrade({ upgrade: upgrade({ phase: "failed", ended_at: ended }) })).toBeUndefined();
    expect(runningUpgrade({})).toBeUndefined();
  });

  it("says when the databases do not answer", () => {
    expect((["trying", "waiting", "copying", "starting"] as const).map((phase) => upgradeStep(upgrade({ phase })).away)).toEqual([false, false, true, true]);
    expect(upgradeStep(upgrade({ phase: "copying", trial_seconds: 17 })).text).toContain("17 seconds");
  });
});

describe("the last upgrade", () => {
  it("tells a failure with its reason, while the version it left still runs", () => {
    const failed = upgrade({ phase: "failed", ended_at: ended, error: "shop-db: 3 rows are missing" });
    expect(upgradeResult({ major: 16, upgrade: failed })).toMatchObject({ tone: "warning", text: expect.stringMatching(/version 16 .* Shop-db: 3 rows are missing\.$/) });
    expect(upgradeResult({ major: 18, upgrade: failed })).toBeUndefined();
  });

  it("tells a trial that worked, and leaves a finished upgrade to the version and the data kept", () => {
    expect(upgradeResult({ major: 16, upgrade: upgrade({ phase: "done", ended_at: ended, try_only: true, trial_seconds: 8 }) })).toMatchObject({ tone: "success", text: expect.stringContaining("8 seconds") });
    const done = upgrade({ phase: "done", ended_at: ended, away_seconds: 33 });
    expect(upgradeResult({ major: 18, upgrade: done })).toBeUndefined();
    const previous = { version: 16, volume: "keelson-postgres-data", size_bytes: 1, left_at: ended };
    expect(previousText({ major: 18, upgrade: done, previous })).toContain("33 seconds");
    expect(previousText({ major: 16, previous: { ...previous, version: 18 } })).not.toContain("away");
  });
});

it("writes a duration in the unit a person would use", () => {
  expect([1, 33, 99, 150, 7200].map(durationText)).toEqual(["1 second", "33 seconds", "99 seconds", "3 minutes", "2 hours"]);
});
