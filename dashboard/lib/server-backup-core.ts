import type { Op, RestoredProject, ServerBackup, ServerBackups, ServerRestore } from "@/contract/types";
import { describeSchedule } from "@/lib/cron-describe";
import type { Tone } from "@/lib/status-core";

// The backups of a server itself: its file, its projects and its secrets, which are nowhere else. Pure.

const PATH = ["platform", "backups", "server"];

/** What the form offers; a schedule of the file that is not one of them is a choice of its own. */
const SCHEDULES = [
  { value: "0 4 * * *", label: "Every night" },
  { value: "0 */6 * * *", label: "Every 6 hours" },
  { value: "0 * * * *", label: "Every hour" },
];

export const OFF = "off";

/** The choices of "How often", the schedule in force among them. */
export function scheduleChoices(current: string | undefined): { value: string; label: string }[] {
  const custom = current && !SCHEDULES.some((s) => s.value === current) ? [{ value: current, label: describeSchedule(current) }] : [];
  return [{ value: OFF, label: "Off" }, ...SCHEDULES, ...custom];
}

/** Writes the schedule; what else the section says (how many stay, a timezone) is left as it is. */
export function serverBackupOps(schedule: string, hasSection: boolean): Op[] {
  if (schedule === OFF) return [{ op: "delete", path: PATH }];
  return hasSection ? [{ op: "set", path: [...PATH, "schedule"], value: schedule }] : [{ op: "set", path: PATH, value: { schedule } }];
}

/** One line on how the backups go, with its tone. */
export function backupSummary(b: ServerBackups): { tone: Tone; label: string } {
  if (b.recipients === 0) return { tone: "muted", label: "Needs a key" };
  if (b.running) return { tone: "info", label: "Running" };
  if (b.last_run && !b.last_run.ok) return { tone: "danger", label: "Failed" };
  if (!b.scheduled) return { tone: "muted", label: "Off" };
  if (!b.last_run) return { tone: "info", label: "Starting" };
  return b.off_server ? { tone: "success", label: "On" } : { tone: "warning", label: "Only on this server" };
}

/** A backup in the list of the restore: whose, when, how large. */
export const serverBackupLabel = (b: ServerBackup): string => `${b.server}, ${b.created_at.slice(0, 16).replace("T", " ")} UTC`;

const STATE: Record<RestoredProject["state"], string> = { new: "added", replaced: "replaced", same: "unchanged" };

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What restoring changes, line by line, as the confirmation lists it. */
export function restoreLines(r: ServerRestore): string[] {
  const lines = [r.server_file_changes ? "The server file is replaced, with its connections and notifications." : "The server file is the same."];
  for (const p of r.projects) lines.push(`Project ${p.name}: ${STATE[p.state]}.`);
  if (r.kept.length > 0) lines.push(`${r.kept.join(", ")}: not in the backup, kept as ${r.kept.length === 1 ? "it is" : "they are"}.`);
  if (r.secrets > 0 || r.connections.length > 0) {
    const what = [r.secrets > 0 ? many(r.secrets, "secret") : "", r.connections.length > 0 ? `the credentials of ${many(r.connections.length, "connection")}` : ""].filter(Boolean);
    lines.push(`${what.join(" and ")} written over what is stored here.`);
  }
  return lines;
}

/** Whether the agent would refuse the restore: its files do not load here. */
export const restoreRefused = (r: ServerRestore): boolean => r.issues.some((i) => i.severity === "error");
