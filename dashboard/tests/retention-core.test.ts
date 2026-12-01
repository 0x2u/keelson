import { describe, expect, it } from "vitest";
import type { Retention } from "@/contract/types";
import { durationDraft, durationText, parseRetention, retentionDraft, retentionOps, retentionRows, roomView, serverRetentionView, spanLabel } from "@/lib/retention-core";

const DAY = 86_400;
const HOUR = 3600;
const inForce: Retention = { deployments: 200, logs_seconds: 30 * DAY, artifacts_seconds: 14 * DAY, stats_seconds: DAY };

describe("durations", () => {
  it("shows whole days as days and anything else as hours", () => {
    expect(durationDraft(30 * DAY)).toEqual({ amount: "30", unit: "days" });
    expect(durationDraft(36 * HOUR)).toEqual({ amount: "36", unit: "hours" });
    expect(durationDraft(HOUR)).toEqual({ amount: "1", unit: "hours" });
    expect(durationDraft(10)).toEqual({ amount: "1", unit: "hours" });
  });

  it("writes them the way the file does: days as Nd, hours as Nh", () => {
    expect(durationText(14 * DAY)).toBe("14d");
    expect(durationText(36 * HOUR)).toBe("36h");
    expect(durationText(HOUR)).toBe("1h");
  });

  it("words a span for people", () => {
    expect(spanLabel(DAY)).toBe("1 day");
    expect(spanLabel(30 * DAY)).toBe("30 days");
    expect(spanLabel(36 * HOUR)).toBe("36 hours");
    expect(spanLabel(HOUR)).toBe("1 hour");
    expect(spanLabel(30 * 60)).toBe("30 minutes");
  });
});

describe("validation", () => {
  it("accepts the retention in force", () => {
    expect(parseRetention(retentionDraft(inForce))).toEqual({ ok: true, value: { deployments: 200, logs: 30 * DAY, artifacts: 14 * DAY, stats: DAY } });
  });

  it("refuses a count under one, a decimal, an empty field and a span the agent would refuse, each at its own field", () => {
    const draft = retentionDraft(inForce);
    const bad = parseRetention({ deployments: "0", logs: { amount: "1.5", unit: "days" }, artifacts: { amount: "", unit: "hours" }, stats: { amount: "0", unit: "hours" } });
    expect(bad).toMatchObject({ ok: false, errors: { deployments: expect.any(String), logs: expect.any(String), artifacts: expect.any(String), stats: expect.stringContaining("At least 1") } });
    expect(parseRetention({ ...draft, deployments: "abc" })).toMatchObject({ ok: false, errors: { deployments: expect.any(String) } });
    expect(parseRetention({ ...draft, logs: { amount: "4000", unit: "days" } })).toMatchObject({ ok: false, errors: { logs: "At most 3650 days." } });
    expect(parseRetention({ ...draft, deployments: "100001" })).toMatchObject({ ok: false, errors: { deployments: "At most 100000." } });
  });
});

describe("the edits", () => {
  const before = retentionDraft(inForce);

  it("writes nothing when nothing changed", () => {
    expect(retentionOps(before, before)).toEqual({ ok: true, ops: [] });
  });

  it("sets only what changed, in the form the file reads", () => {
    const draft = { ...before, deployments: "20", logs: { amount: "36", unit: "hours" as const } };
    expect(retentionOps(before, draft)).toEqual({
      ok: true,
      ops: [
        { op: "set", path: ["platform", "retention", "deployments"], value: 20 },
        { op: "set", path: ["platform", "retention", "logs"], value: "36h" },
      ],
    });
  });

  it("sees the same span in another unit as no change", () => {
    expect(retentionOps(before, { ...before, logs: { amount: "720", unit: "hours" } })).toEqual({ ok: true, ops: [] });
  });

  it("answers the errors instead of edits for an invalid form", () => {
    expect(retentionOps(before, { ...before, deployments: "0" })).toMatchObject({ ok: false, errors: { deployments: expect.any(String) } });
  });
});

describe("the view", () => {
  const storage = {
    retention: inForce,
    database_bytes: 5 * 1024 * 1024,
    artifacts_bytes: 1024 * 1024,
    tables: [
      { name: "events", rows: 10, bytes: 100 },
      { name: "logs", rows: 5000, bytes: 4 * 1024 * 1024 },
      { name: "runs", rows: 3, bytes: 2048 },
    ],
  };

  it("words the retention in force", () => {
    expect(retentionRows(inForce)).toEqual([
      { key: "deployments", label: "Deployments", value: "200 deployments per service and environment" },
      { key: "logs", label: "Logs", value: "30 days" },
      { key: "artifacts", label: "Artifacts", value: "14 days" },
      { key: "stats", label: "Stats", value: "1 day" },
    ]);
  });

  it("sums the room history takes and lists the largest tables first", () => {
    expect(roomView(storage, 2)).toEqual({
      database: "5.0 MiB",
      artifacts: "1.0 MiB",
      total: "6.0 MiB",
      tables: [
        { name: "logs", rows: 5000, size: "4.0 MiB" },
        { name: "runs", rows: 3, size: "2.0 KiB" },
      ],
    });
  });

  const meta = { id: "s1", name: "alpha", url: "", transport: "direct" as const, serves: true, canDeploy: true };

  it("makes a ready section from a snapshot that has its storage, keeping the file's hash for the form", () => {
    const view = serverRetentionView({ server: meta, reach: "up", system: { storage } as never, info: { read_only: false } as never }, "h1");
    expect(view).toMatchObject({ id: "s1", name: "alpha", state: { kind: "ready", baseHash: "h1", readOnly: false, draft: before() } });
    expect(serverRetentionView({ server: meta, reach: "up", system: { storage } as never, info: { read_only: true } as never }, null).state).toMatchObject({ baseHash: null, readOnly: true });
  });

  it("says why a server shows nothing: its error when it is down, or that it did not report", () => {
    expect(serverRetentionView({ server: meta, reach: "down", error: "connect ECONNREFUSED" }, null).state).toEqual({ kind: "unavailable", reason: "connect ECONNREFUSED" });
    expect(serverRetentionView({ server: meta, reach: "up" }, null).state).toEqual({ kind: "unavailable", reason: "The agent did not report what it keeps." });
  });
});

function before() {
  return retentionDraft(inForce);
}
