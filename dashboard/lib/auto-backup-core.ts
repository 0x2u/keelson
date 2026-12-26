import type { Tone } from "@/lib/status-core";

// The copies of the dashboard's own data that a server keeps for it: how often, and how they go. Pure.

const HOUR = 60 * 60 * 1000;

export interface BackupPlan {
  /** The server that keeps the copies; null when they are off, or when that server was removed. */
  serverId: string | null;
  everyHours: number;
  keep: number;
  /** The last try, and what came of it. */
  lastRunAt: number | null;
  lastError: string | null;
  lastOkAt: number | null;
  lastKey: string | null;
  lastSize: number | null;
  /** False when the copies are only on the server's own disk. */
  offServer: boolean | null;
}

export const EVERY = [
  { value: "24", label: "Every day" },
  { value: "6", label: "Every 6 hours" },
  { value: "1", label: "Every hour" },
];
export const KEEP = [
  { value: "7", label: "The newest 7" },
  { value: "14", label: "The newest 14" },
  { value: "30", label: "The newest 30" },
];
export const DEFAULT_EVERY = 24;
export const DEFAULT_KEEP = 14;

/** When the next copy is due: at once when none was tried, an hour after a failure. Null when they are off. */
export function nextRunAt(p: BackupPlan): number | null {
  if (p.serverId === null) return null;
  if (p.lastRunAt === null) return 0;
  return p.lastRunAt + (p.lastError === null ? p.everyHours * HOUR : HOUR);
}

export function planSummary(p: BackupPlan | undefined): { tone: Tone; label: string } {
  if (!p || p.serverId === null) return { tone: "muted", label: "Off" };
  if (p.lastError !== null) return { tone: "danger", label: "Failed" };
  if (p.lastRunAt === null) return { tone: "info", label: "Starting" };
  return p.offServer ? { tone: "success", label: "On" } : { tone: "warning", label: "Only on that server" };
}
