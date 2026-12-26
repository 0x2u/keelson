import type { JobRun } from "@/contract/types";

// What the pages say about the runs of a job and of a database: a database's runs are its backups, its restores and its
// clones in one list, newest first, and this tells the backups from the runs that replaced the data.

/** The id of the element of one run in a list: the target of the toast's link (#run-<id>). */
export function runAnchor(runId: string): string {
  return `run-${runId}`;
}

/** The run named by the page's `?run=` parameter, when there is one (the parameter may repeat). */
export function highlightedRun(param: string | string[] | undefined): string | undefined {
  const value = Array.isArray(param) ? param[0] : param;
  return value === undefined || value === "" ? undefined : value;
}

/**
 * Whether a run of a database replaced its data: a restore or a clone. The agent records them with the triggers "restore"
 * and "clone", which the contract's `JobRunTrigger` (schedule, manual) does not list: a backup and a job's run carry those.
 */
export const isRestoreRun = (run: Pick<JobRun, "trigger">): boolean => ["restore", "clone"].includes(run.trigger as string);

export interface DatabaseRuns {
  backups: JobRun[];
  /** Restores and clones: the runs that replaced the database's data. */
  restores: JobRun[];
}

/** A database's runs as two lists, each newest first. */
export function splitRuns(runs: readonly JobRun[]): DatabaseRuns {
  const newest = (a: JobRun, b: JobRun) => Date.parse(b.started_at) - Date.parse(a.started_at);
  const sorted = [...runs].sort(newest);
  return { backups: sorted.filter((r) => !isRestoreRun(r)), restores: sorted.filter(isRestoreRun) };
}

export interface RowCounts {
  /** "row counts (2 tables, public ones by name, the others as schema.table)" */
  summary: string;
  tables: { name: string; rows: number }[];
}

const ROW_COUNTS = /^(row counts \([^)]*\)): (.+)$/;

/**
 * The row counts a restore ends with (its last line: "row counts (2 tables, ...): orders=7, users=42"), to compare with the
 * source. Null when the output has none: a backup, a failed restore, or counts that were unavailable.
 */
export function parseRowCounts(output: string | undefined): RowCounts | null {
  if (!output) return null;
  const lines = output.trimEnd().split("\n");
  const m = ROW_COUNTS.exec(lines[lines.length - 1] ?? "");
  if (!m) return null;
  const tables: RowCounts["tables"] = [];
  for (const part of m[2].split(", ")) {
    const at = part.lastIndexOf("=");
    const rows = Number(part.slice(at + 1));
    if (at <= 0 || !Number.isInteger(rows) || rows < 0) continue;
    tables.push({ name: part.slice(0, at), rows });
  }
  return tables.length === 0 ? null : { summary: m[1], tables };
}

/** The most recent of the runs, by start time. */
export function latestRun(runs: readonly JobRun[] | undefined): JobRun | undefined {
  let best: JobRun | undefined;
  for (const r of runs ?? []) if (best === undefined || Date.parse(r.started_at) > Date.parse(best.started_at)) best = r;
  return best;
}

/** Whether a page showing these runs should keep refreshing: one is still running. */
export function anyRunning(...lists: (readonly JobRun[] | undefined)[]): boolean {
  return lists.some((runs) => runs?.some((r) => r.status === "running"));
}
