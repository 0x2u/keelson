import type { Op, Retention, Storage, TableSize } from "@/contract/types";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { formatBytes } from "@/lib/format";

// What a server keeps and how long: the retention in force (System.storage), the room history takes, and the edit of
// `platform.retention` in the server's file. Pure: the page reads the snapshots, the action sends the operations.

const HOUR = 3600;
const DAY = 24 * HOUR;

/** The agent refuses less than an hour ("nothing is kept forever, but nothing is dropped at once either"), and a count under one. */
export const MIN_DEPLOYMENTS = 1;
/** An upper bound that is a typo guard, not a rule of the agent: ten years of days, a hundred thousand deployments. */
export const MAX_DEPLOYMENTS = 100_000;
export const MAX_DAYS = 3650;

export type RetentionUnit = "hours" | "days";

export const UNIT_OPTIONS: { value: RetentionUnit; label: string }[] = [
  { value: "days", label: "days" },
  { value: "hours", label: "hours" },
];

/** The three durations of the policy, by the key the file uses. */
export const DURATION_KEYS = ["logs", "artifacts", "stats"] as const;
export type DurationKey = (typeof DURATION_KEYS)[number];

export const DURATION_LABELS: Record<DurationKey, { label: string; help: string }> = {
  logs: { label: "Logs", help: "How long the logs of deployments and jobs, and the past logs of containers, are kept." },
  artifacts: { label: "Artifacts", help: "How long the versions of static and files services and the staged artifacts are kept." },
  stats: { label: "Stats", help: "How long the resource history of containers and of the machine is kept." },
};

/** A duration as typed: a number and a unit. */
export interface DurationDraft {
  amount: string;
  unit: RetentionUnit;
}

export interface RetentionDraft {
  deployments: string;
  logs: DurationDraft;
  artifacts: DurationDraft;
  stats: DurationDraft;
}

export type RetentionErrors = Partial<Record<"deployments" | DurationKey, string>>;

/** Whole days read as days, anything else as hours (rounded to the hour: the file does not keep less than one). */
export function durationDraft(seconds: number): DurationDraft {
  if (seconds >= DAY && seconds % DAY === 0) return { amount: String(seconds / DAY), unit: "days" };
  return { amount: String(Math.max(1, Math.round(seconds / HOUR))), unit: "hours" };
}

/** The form's starting point: the retention in force. */
export function retentionDraft(r: Retention): RetentionDraft {
  return { deployments: String(r.deployments), logs: durationDraft(r.logs_seconds), artifacts: durationDraft(r.artifacts_seconds), stats: durationDraft(r.stats_seconds) };
}

const WHOLE = /^\d+$/;

const draftSeconds = (d: DurationDraft): number => Number(d.amount) * (d.unit === "days" ? DAY : HOUR);

function parseDuration(d: DurationDraft): { ok: true; seconds: number } | { ok: false; error: string } {
  const text = d.amount.trim();
  if (!WHOLE.test(text)) return { ok: false, error: "A whole number, at least 1." };
  if (Number(text) < 1) return { ok: false, error: "At least 1: nothing is kept forever, but nothing is dropped at once either." };
  const seconds = draftSeconds(d);
  if (seconds > MAX_DAYS * DAY) return { ok: false, error: `At most ${MAX_DAYS} days.` };
  return { ok: true, seconds };
}

export interface RetentionValue {
  deployments: number;
  logs: number;
  artifacts: number;
  stats: number;
}

/** What the form says, in numbers and seconds; or what is wrong, per field. */
export function parseRetention(draft: RetentionDraft): { ok: true; value: RetentionValue } | { ok: false; errors: RetentionErrors } {
  const errors: RetentionErrors = {};
  const count = draft.deployments.trim();
  let deployments = 0;
  if (!WHOLE.test(count) || Number(count) < MIN_DEPLOYMENTS) errors.deployments = `A whole number, at least ${MIN_DEPLOYMENTS}.`;
  else if (Number(count) > MAX_DEPLOYMENTS) errors.deployments = `At most ${MAX_DEPLOYMENTS}.`;
  else deployments = Number(count);
  const seconds = {} as Record<DurationKey, number>;
  for (const key of DURATION_KEYS) {
    const parsed = parseDuration(draft[key]);
    if (parsed.ok) seconds[key] = parsed.seconds;
    else errors[key] = parsed.error;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { deployments, logs: seconds.logs, artifacts: seconds.artifacts, stats: seconds.stats } };
}

/** The duration as the file writes it: "14d" for whole days, otherwise hours ("36h"). A bare number is refused by the agent. */
export function durationText(seconds: number): string {
  return seconds % DAY === 0 ? `${seconds / DAY}d` : `${Math.round(seconds / HOUR)}h`;
}

/**
 * The edits that turn what the form started from (`before`) into what it says: one `set` per value that differs, so a value left
 * alone is not written into the file (the agent keeps its default for it). An empty list means there is nothing to save.
 */
export function retentionOps(before: RetentionDraft, draft: RetentionDraft): { ok: true; ops: Op[] } | { ok: false; errors: RetentionErrors } {
  const parsed = parseRetention(draft);
  if (!parsed.ok) return parsed;
  const ops: Op[] = [];
  const set = (key: string, value: number | string) => ops.push({ op: "set", path: ["platform", "retention", key], value });
  if (parsed.value.deployments !== Number(before.deployments)) set("deployments", parsed.value.deployments);
  for (const key of DURATION_KEYS) {
    if (parsed.value[key] !== draftSeconds(before[key])) set(key, durationText(parsed.value[key]));
  }
  return { ok: true, ops };
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "30 days", "36 hours", "1 hour": a span for people. */
export function spanLabel(seconds: number): string {
  if (seconds >= DAY && seconds % DAY === 0) return plural(seconds / DAY, "day");
  if (seconds >= HOUR) return plural(Math.round(seconds / HOUR), "hour");
  return plural(Math.max(1, Math.round(seconds / 60)), "minute");
}

/** The retention in force as label and sentence, in the order of the form. */
export function retentionRows(r: Retention): { key: "deployments" | DurationKey; label: string; value: string }[] {
  return [
    { key: "deployments", label: "Deployments", value: `${plural(r.deployments, "deployment")} per service and environment` },
    { key: "logs", label: DURATION_LABELS.logs.label, value: spanLabel(r.logs_seconds) },
    { key: "artifacts", label: DURATION_LABELS.artifacts.label, value: spanLabel(r.artifacts_seconds) },
    { key: "stats", label: DURATION_LABELS.stats.label, value: spanLabel(r.stats_seconds) },
  ];
}

export interface RoomView {
  database: string;
  artifacts: string;
  total: string;
  /** The largest tables of the agent's database, largest first. */
  tables: { name: string; rows: number; size: string }[];
}

/** The room history takes on the server: the agent's database, the artifacts, and what in the database is largest. */
export function roomView(storage: Pick<Storage, "database_bytes" | "artifacts_bytes" | "tables">, tableLimit = 5): RoomView {
  const largest = [...storage.tables].sort((a: TableSize, b: TableSize) => b.bytes - a.bytes).slice(0, tableLimit);
  return {
    database: formatBytes(storage.database_bytes),
    artifacts: formatBytes(storage.artifacts_bytes),
    total: formatBytes(storage.database_bytes + storage.artifacts_bytes),
    tables: largest.map((t) => ({ name: t.name, rows: t.rows, size: formatBytes(t.bytes) })),
  };
}

export type ServerRetentionState =
  | {
      kind: "ready";
      rows: ReturnType<typeof retentionRows>;
      room: RoomView;
      /** What the form starts from. */
      draft: RetentionDraft;
      /** The hash of the server's file the form edits; null when the file could not be read, and then nothing can be saved. */
      baseHash: string | null;
      /** The agent has no engine and refuses every write. */
      readOnly: boolean;
    }
  | { kind: "unavailable"; reason: string };

export interface ServerRetentionView {
  id: string;
  name: string;
  state: ServerRetentionState;
}

/** One server's section of the page: what its snapshot says it keeps, or why it says nothing. */
export function serverRetentionView(snapshot: Pick<ServerSnapshot, "server" | "reach" | "error" | "system" | "info">, baseHash: string | null): ServerRetentionView {
  const { id, name } = snapshot.server;
  const storage = snapshot.system?.storage;
  if (!storage) {
    const reason = snapshot.reach === "up" ? "The agent did not report what it keeps." : (snapshot.error ?? "The agent does not answer yet.");
    return { id, name, state: { kind: "unavailable", reason } };
  }
  return {
    id,
    name,
    state: { kind: "ready", rows: retentionRows(storage.retention), room: roomView(storage), draft: retentionDraft(storage.retention), baseHash, readOnly: snapshot.info?.read_only ?? false },
  };
}
