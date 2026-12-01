import type { Build, Retention, Storage, System, ServerInfo } from "@/contract/types";
import { formatBytes } from "@/lib/format";
import type { Tone } from "@/lib/status-core";

// What a server's overview says besides its verdict and its services: the build queue, what the agent keeps and for how long,
// and the platform it runs on. All of it comes from `System` and `ServerInfo`, which the fleet cache already holds. Pure: the
// page lays it out.

/** Where the build queue stands: how many builds go and wait, of the capacity the server has for them. */
export interface BuildView {
  tone: Tone;
  /** "Idle", "2 of 2 running, 1 waiting", "Queue full". */
  text: string;
  running: number;
  queued: number;
  parallel: number;
  queueCapacity: number;
  /** The ceilings of a build, as lines: memory, CPUs, timeout, source size. Absent ceilings are not listed. */
  limits: { label: string; value: string }[];
}

/** "30 s", "10 min", "2 h": a duration in seconds in one unit. */
export function secondsText(seconds: number): string {
  if (seconds < 90) return `${seconds} s`;
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min`;
  if (seconds < 48 * 3600) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86_400)} days`;
}

export function buildView(build: Build): BuildView {
  const { running, queued, parallel, queue_capacity: queueCapacity, limits } = build;
  const full = queueCapacity > 0 && queued >= queueCapacity;
  const text = full ? "Queue full: new builds are refused" : running === 0 && queued === 0 ? "Idle" : `${running} of ${parallel} running${queued > 0 ? `, ${queued} waiting` : ""}`;
  const rows: { label: string; value: string }[] = [];
  if (limits.memory_bytes > 0) rows.push({ label: "Memory per build", value: formatBytes(limits.memory_bytes) });
  if (limits.cpus > 0) rows.push({ label: "CPUs per build", value: String(limits.cpus) });
  if (limits.timeout_seconds > 0) rows.push({ label: "Timeout", value: secondsText(limits.timeout_seconds) });
  if (limits.max_source_bytes > 0) rows.push({ label: "Largest source", value: formatBytes(limits.max_source_bytes) });
  rows.push({ label: "Images kept per service", value: String(limits.keep_images) });
  return { tone: full ? "danger" : queued > 0 ? "warning" : "success", text, running, queued, parallel, queueCapacity, limits: rows };
}

/** One kind of data the agent keeps, how much room it takes and how long it is kept. */
export interface StorageRow {
  label: string;
  /** Absent for what is not measured per kind (logs and statistics live in the database file). */
  bytes?: number;
  retention: string;
}

/** Nothing is kept forever: every kind says how long. */
export function storageRows(storage: Pick<Storage, "retention" | "database_bytes" | "artifacts_bytes">): StorageRow[] {
  const r: Retention = storage.retention;
  return [
    { label: "Deployments", retention: `The latest ${r.deployments} of each service and environment` },
    { label: "Logs", retention: secondsText(r.logs_seconds) },
    { label: "Statistics", retention: secondsText(r.stats_seconds) },
    { label: "Artifacts", bytes: storage.artifacts_bytes, retention: secondsText(r.artifacts_seconds) },
    { label: "Agent database", bytes: storage.database_bytes, retention: "Holds the records above" },
  ];
}

export interface PlatformFact {
  label: string;
  value: string;
}

/** The machine and the engine in a few facts: hostname, engine, platform, uptime is the health card's. */
export function platformFacts(system: Pick<System, "host" | "engine" | "engine_error" | "os" | "arch">, info: Pick<ServerInfo, "version" | "api" | "schema" | "labels" | "started_at">): PlatformFact[] {
  const facts: PlatformFact[] = [];
  if (system.host.hostname) facts.push({ label: "Host", value: system.host.hostname });
  facts.push({ label: "Platform", value: [system.os, system.arch].filter(Boolean).join("/") || "Unknown" });
  facts.push({ label: "Engine", value: system.engine ? `Docker ${system.engine.version}` : (system.engine_error ?? "Not available") });
  facts.push({ label: "Agent", value: `${info.version} (API ${info.api}, schema ${info.schema})` });
  for (const [name, value] of Object.entries(info.labels).sort(([a], [b]) => a.localeCompare(b))) facts.push({ label: `Label ${name}`, value });
  return facts;
}
