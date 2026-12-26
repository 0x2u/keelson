import { describe, expect, it } from "vitest";
import type { ServerBackups, ServerRestore } from "@/contract/types";
import { backupSummary, OFF, restoreLines, restoreRefused, scheduleChoices, serverBackupOps } from "@/lib/server-backup-core";

const run = (ok: boolean) => ({ started_at: "2026-12-01T04:00:00Z", ended_at: "2026-12-01T04:00:01Z", ok });
const backups = (over: Partial<ServerBackups> = {}): ServerBackups => ({ scheduled: true, schedule: "0 4 * * *", keep: 14, recipients: 1, destinations: ["s3/offsite"], off_server: true, running: false, last_run: run(true), last_success: run(true), items: [], ...over });

describe("the schedule of a server's backups", () => {
  it("keeps the rest of the section when only the time changes", () => {
    expect(serverBackupOps("0 * * * *", true)).toEqual([{ op: "set", path: ["platform", "backups", "server", "schedule"], value: "0 * * * *" }]);
    expect(serverBackupOps("0 * * * *", false)).toEqual([{ op: "set", path: ["platform", "backups", "server"], value: { schedule: "0 * * * *" } }]);
    expect(serverBackupOps(OFF, true)).toEqual([{ op: "delete", path: ["platform", "backups", "server"] }]);
  });

  it("offers the schedule of the file when it is not one of the usual ones", () => {
    expect(scheduleChoices("0 4 * * *").map((c) => c.value)).toEqual([OFF, "0 4 * * *", "0 */6 * * *", "0 * * * *"]);
    expect(scheduleChoices("30 2 * * *").at(-1)).toEqual({ value: "30 2 * * *", label: "Every day at 02:30" });
  });
});

describe("how the backups go", () => {
  it("is never good news when nothing leaves the server, nothing can be written or the last one failed", () => {
    expect(backupSummary(backups()).tone).toBe("success");
    expect(backupSummary(backups({ off_server: false })).tone).toBe("warning");
    expect(backupSummary(backups({ last_run: run(false) })).tone).toBe("danger");
    expect(backupSummary(backups({ recipients: 0 })).label).toBe("Needs a key");
    // One made by hand that failed is said even without a schedule.
    expect(backupSummary(backups({ scheduled: false, last_run: run(false) })).tone).toBe("danger");
    expect(backupSummary(backups({ scheduled: false })).label).toBe("Off");
  });
});

describe("what a restore changes", () => {
  const found: ServerRestore = {
    server: "atlas", taken_at: "2026-12-01T04:00:00Z", agent_version: "v1.0.0", server_file_changes: true,
    projects: [{ name: "blog", state: "new" }, { name: "shop", state: "replaced" }],
    kept: ["ops"], secrets: 2, connections: ["s3/offsite"], serving: [], issues: [], applied: false,
  };

  it("names every project and says what is overwritten", () => {
    expect(restoreLines(found)).toEqual([
      "The server file is replaced, with its connections and notifications.",
      "Project blog: added.",
      "Project shop: replaced.",
      "ops: not in the backup, kept as it is.",
      "2 secrets and the credentials of 1 connection written over what is stored here.",
    ]);
    expect(restoreLines({ ...found, server_file_changes: false, projects: [], kept: [], secrets: 0, connections: [] })).toEqual(["The server file is the same."]);
  });

  it("is refused by an error, not by a warning", () => {
    expect(restoreRefused({ ...found, issues: [{ severity: "warning", path: "shop", message: "m" }] })).toBe(false);
    expect(restoreRefused({ ...found, issues: [{ severity: "error", path: "shop", message: "m" }] })).toBe(true);
  });
});
