import type { KeyCheck, KeyFailure, RestoreTest, TableCount } from "@/contract/types";
import { firstLine } from "@/lib/attention-core";
import { formatBytes } from "@/lib/format";
import type { StatusView } from "@/lib/status-core";

// What the two proofs of a backup (does the key open it, does it restore) say about what happened. Pure: the dialogs lay it
// out. Nothing here ever holds a secret key: the dialogs clear it once the request is sent.

/** How often a running restore test is asked about, and how long the dialog waits before it says the agent is taking long. */
export const TEST_POLL_MS = 2000;
export const TEST_GIVE_UP_MS = 15 * 60_000;

const KEY_REASONS: Record<KeyFailure, string> = {
  wrong_key: "That key does not open this backup: it is not one of the keys the backup was encrypted to.",
  not_age: "That file is not an age-encrypted backup, so no key can open it.",
  no_backup: "There is no backup to check yet.",
  fetch_failed: "The backup could not be read from its destination. Try again; if it keeps failing, check the destination.",
};

export interface KeyProofView {
  ok: boolean;
  text: string;
}

/** The answer of the key proof in words. A wrong key is a result, not an error. */
export function keyProofView(result: KeyCheck): KeyProofView {
  if (!result.ok) return { ok: false, text: KEY_REASONS[result.reason ?? "fetch_failed"] };
  return { ok: true, text: result.backup_time ? `The key opens the backup of ${result.backup_time.slice(0, 16).replace("T", " ")} UTC.` : "The key opens the backup." };
}

/** What the verdict means, in the wording of the rule the agent applies (see the agent's restore test). */
export const VERDICT_RULE =
  "Passed means the restore completed without error, the restored database has at least one table, and it holds rows unless the live database holds none. The counts differ because the backup is older: that is reported, not judged.";

/** The same rule for a volume, whose test reads the archive instead of restoring it. */
export const VOLUME_VERDICT_RULE =
  "Passed means the archive was read to its end without error, and it holds files unless the volume holds none. The figures differ because the backup is older: that is reported, not judged.";

export interface RestoreRow {
  table: string;
  backup: string;
  live: string;
}

const count = (n: number | null): string => (n === null ? "not there" : n.toLocaleString("en-US"));

/**
 * The tables of a test as rows "in the backup / now", the tables that differ in presence (only in one of them) last. A
 * volume has no table: its test reports its number of files and their size in the same shape.
 */
export function restoreRows(tables: readonly TableCount[] | null | undefined, engine?: string): RestoreRow[] {
  const both = (t: TableCount) => t.backup_rows !== null && t.live_rows !== null;
  return [...(tables ?? [])]
    .sort((a, b) => Number(!both(a)) - Number(!both(b)) || a.name.localeCompare(b.name))
    .map((t) => {
      if (engine !== "volume") return { table: t.name, backup: count(t.backup_rows), live: count(t.live_rows) };
      const shown = (n: number | null) => (n !== null && t.name === "bytes" ? formatBytes(n) : count(n));
      return { table: t.name === "bytes" ? "Size" : "Files", backup: shown(t.backup_rows), live: shown(t.live_rows) };
    });
}

export type TestProgress = { phase: "running" } | { phase: "passed" | "failed"; headline: string; error?: string; rows: RestoreRow[] };

/** Where a restore test stands, with its table rows once it has finished. */
export function testProgress(test: RestoreTest, engine?: string): TestProgress {
  if (test.status === "running") return { phase: "running" };
  const rows = restoreRows(test.tables, engine);
  if (test.status === "passed") return { phase: "passed", headline: `The backup of ${test.backup_time.slice(0, 16).replace("T", " ")} UTC restored.`, rows };
  const error = firstLine(test.error);
  return { phase: "failed", headline: "The restore did not complete.", ...(error ? { error } : {}), rows };
}

/** How a restore test ended, as a state: running, passed or failed. */
export function restoreTestView(test: RestoreTest): StatusView {
  const phase = testProgress(test).phase;
  if (phase === "running") return { tone: "info", label: "Running", live: true };
  return phase === "passed" ? { tone: "success", label: "Passed" } : { tone: "danger", label: "Failed" };
}

/** The toasts of the proofs: sentence case, no trailing period. */
export const readinessToast = {
  keyProven: (database: string): string => `Key proven for ${database}`,
  restorePassed: (database: string): string => `Restore test of ${database} passed`,
  restoreFailed: (database: string): string => `Restore test of ${database} failed`,
} as const;
