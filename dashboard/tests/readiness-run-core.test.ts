import { describe, expect, it } from "vitest";
import type { RestoreTest } from "@/contract/types";
import { formatBytes } from "@/lib/format";
import { keyProofView, readinessToast, restoreRows, TEST_GIVE_UP_MS, TEST_POLL_MS, testProgress, VERDICT_RULE } from "@/lib/readiness-run-core";

const test = (over: Partial<RestoreTest> = {}): RestoreTest => ({
  project: "shop",
  service: "db",
  env: "production",
  id: "t1",
  backup: "shop/dump.age",
  backup_time: "2026-11-20T03:00:30Z",
  started_at: "2026-11-20T12:00:00Z",
  status: "passed",
  tables: [],
  ...over,
});

describe("the answer of a key proof", () => {
  it("says which backup the key opens", () => {
    expect(keyProofView({ ok: true, backup_time: "2026-11-20T03:00:30Z" })).toEqual({ ok: true, text: "The key opens the backup of 2026-11-20 03:00 UTC." });
    expect(keyProofView({ ok: true })).toEqual({ ok: true, text: "The key opens the backup." });
  });

  it("is a result, not an error, when the key does not open it, and says why", () => {
    expect(keyProofView({ ok: false, reason: "wrong_key" })).toMatchObject({ ok: false, text: expect.stringMatching(/not one of the keys/) });
    expect(keyProofView({ ok: false, reason: "not_age" }).text).toMatch(/not an age-encrypted backup/);
    expect(keyProofView({ ok: false, reason: "no_backup" }).text).toMatch(/no backup/i);
    expect(keyProofView({ ok: false }).text).toMatch(/could not be read/);
  });
});

describe("the rows of a restore test", () => {
  it("shows the counts in the backup and now, the tables present in only one of them last", () => {
    expect(
      restoreRows([
        { name: "z_only_now", backup_rows: null, live_rows: 3 },
        { name: "users", backup_rows: 1234, live_rows: 1300 },
        { name: "orders", backup_rows: 7, live_rows: 9 },
        { name: "a_only_backup", backup_rows: 2, live_rows: null },
      ]),
    ).toEqual([
      { table: "orders", backup: "7", live: "9" },
      { table: "users", backup: "1,234", live: "1,300" },
      { table: "a_only_backup", backup: "2", live: "not there" },
      { table: "z_only_now", backup: "not there", live: "3" },
    ]);
  });

  it("shows the files and their size for a volume, which has no table", () => {
    expect(
      restoreRows(
        [
          { name: "files", backup_rows: 1200, live_rows: 1300 },
          { name: "bytes", backup_rows: 2_000_000, live_rows: null },
        ],
        "volume",
      ),
    ).toEqual([
      { table: "Files", backup: "1,200", live: "1,300" },
      { table: "Size", backup: formatBytes(2_000_000), live: "not there" },
    ]);
  });

  it("has no row for a test that counted nothing", () => {
    expect(restoreRows(undefined)).toEqual([]);
    expect(restoreRows(null)).toEqual([]);
  });
});

describe("where a restore test stands", () => {
  it("is running until the agent says otherwise", () => {
    expect(testProgress(test({ status: "running" }))).toEqual({ phase: "running" });
  });

  it("passed: names the backup and carries the rows", () => {
    expect(testProgress(test({ tables: [{ name: "orders", backup_rows: 7, live_rows: 9 }] }))).toEqual({
      phase: "passed",
      headline: "The backup of 2026-11-20 03:00 UTC restored.",
      rows: [{ table: "orders", backup: "7", live: "9" }],
    });
  });

  it("failed: gives the first line of the error", () => {
    expect(testProgress(test({ status: "failed", error: "pg_restore: boom\nsecond line" }))).toEqual({ phase: "failed", headline: "The restore did not complete.", error: "pg_restore: boom", rows: [] });
    expect(testProgress(test({ status: "failed" }))).not.toHaveProperty("error");
  });
});

describe("the words and the pace of the proofs", () => {
  it("states the rule of the verdict, and polls faster than it gives up", () => {
    expect(VERDICT_RULE).toMatch(/^Passed means/);
    expect(TEST_POLL_MS).toBeLessThan(TEST_GIVE_UP_MS);
  });

  it("writes the toasts in sentence case without a final period", () => {
    expect(readinessToast.keyProven("shop/db@production")).toBe("Key proven for shop/db@production");
    expect(readinessToast.restorePassed("shop/db@production")).toBe("Restore test of shop/db@production passed");
    expect(readinessToast.restoreFailed("shop/db@production")).toBe("Restore test of shop/db@production failed");
  });
});
