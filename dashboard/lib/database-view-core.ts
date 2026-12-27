import type { Backup, BackupInfo, DatabaseInfo, PostgresStatus, Proof, Ref, RestoreTest, ServiceView } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { runAnchor } from "@/lib/run-core";
import { containerStatus, POSTGRES_STATES, type BACKUP_STATES, type StatusView } from "@/lib/status-core";
import type { OutcomeToast } from "@/lib/toast-core";

// The databases of a server as its pages list them: the services of kind database, with how their backups stand. Pure: the
// pages lay it out. The attention model judges a failed or a missed backup; this adds what it leaves out on purpose (no backup
// configured, paused) so those are flagged too, and what to say about each.

const enc = encodeURIComponent;

/** The databases of one server. */
export const databasesHref = (serverId: string): string => `/servers/${enc(serverId)}/databases`;

/** One database's page, or one of its runs (the toast's link): `?run=` marks it and the anchor scrolls to it. */
export function databaseHref(serverId: string, ref: Ref, runId?: string): string {
  const page = `${databasesHref(serverId)}/${enc(refKey(ref))}`;
  return runId ? `${page}?run=${enc(runId)}#${runAnchor(runId)}` : page;
}

/** Where a database's backups stand: the keys of the status vocabulary. */
export type BackupState = keyof typeof BACKUP_STATES;

/** Lower is more urgent. */
const ORDER: Record<BackupState, number> = {
  failed: 0,
  overdue: 1,
  "never-scheduled": 1,
  "not-configured": 2,
  paused: 3,
  "first-pending": 4,
  running: 5,
  ok: 6,
};

/** Whether a state is something to act on: the rows to flag. Waiting for the first scheduled backup and a running one are not. */
/** Why a backup was made, when it is neither scheduled nor asked for. */
export const BACKUP_KINDS = { "pre-deploy": "Before a deployment", "pre-restore": "Before a restore" } as const;

/** What the panel of the console reads of a database when it is picked: its backups, newest first, and its last restore test. */
export interface DatabaseFacts {
  info: DatabaseInfo;
  backups: Backup[];
  /** The destinations cannot be listed. */
  error?: string;
  lastTest?: RestoreTest;
  /** The agent can restore this engine. */
  restorable: boolean;
}

export const isProblem = (state: BackupState): boolean => ORDER[state] <= ORDER.paused;

/** Where the backups of a database stand, from its backup section and the run of its job. */
export function backupState(backups: BackupInfo | undefined): BackupState {
  if (!backups) return "not-configured";
  if (backups.paused) return "paused";
  const run = backups.last_run;
  if (run?.status === "failed") return "failed";
  if (run?.status === "missed") return "overdue";
  if (!run) return backups.next_run ? "first-pending" : "never-scheduled";
  return run.status === "running" ? "running" : "ok";
}

export interface DatabaseRow {
  ref: Ref;
  service: ServiceView;
  database: DatabaseInfo;
  state: BackupState;
  /** Why, with the cause the agent gave; absent when there is nothing to say. */
  detail?: string;
}

const DETAILED: readonly BackupState[] = ["failed", "overdue"];

/** The rows of a server's databases, the ones whose backup needs a look first (failed, overdue, none, paused), each group by reference. */
export function databaseRows(projects: readonly { services: readonly ServiceView[] }[]): DatabaseRow[] {
  const rows: DatabaseRow[] = [];
  for (const p of projects) {
    for (const svc of p.services) {
      if (svc.kind !== "database" || !svc.database) continue;
      const state = backupState(svc.database.backups);
      const run = svc.database.backups?.last_run;
      const cause = run?.detail ?? run?.output;
      rows.push({
        ref: { project: svc.project, service: svc.service, env: svc.env },
        service: svc,
        database: svc.database,
        state,
        ...(DETAILED.includes(state) && cause ? { detail: cause } : {}),
      });
    }
  }
  return rows.sort((a, b) => ORDER[a.state] - ORDER[b.state] || refKey(a.ref).localeCompare(refKey(b.ref)));
}

/** The database of a reference among a server's projects, or undefined. */
export function findDatabase(projects: readonly { services: readonly ServiceView[] }[], ref: Ref): DatabaseRow | undefined {
  return databaseRows(projects).find((r) => refKey(r.ref) === refKey(ref));
}

/** The engines whose database is files on the server: restored in place only, with the services that mount them stopped. */
export const isFileEngine = (engine: string): boolean => engine === "sqlite" || engine === "volume";

/** Where a database lives in one word: on the platform, in files of this server, or declared from outside. */
export const hostingLabel = (db: Pick<DatabaseInfo, "engine" | "managed">): string => (db.managed ? "Managed" : isFileEngine(db.engine) ? "On this server" : "External");

/** "user@db:5432/shop" (a server, without a password: the agent holds none to show), "data:/app.sqlite" / "/srv/app.sqlite" (a file), or "data" (a volume). */
export function addressOf(db: DatabaseInfo): string {
  if (db.engine === "volume") return db.volume ?? "";
  if (db.path) return db.volume ? `${db.volume}:${db.path}` : db.path;
  const host = db.host ? `${db.host}${db.port ? `:${db.port}` : ""}` : "";
  const name = db.database ?? "";
  const path = host && name ? `${host}/${name}` : host || name;
  return db.user && path ? `${db.user}@${path}` : path;
}

/** A database reached with a password (a server, not a file): only then does a missing password matter. */
export const needsPassword = (db: Pick<DatabaseInfo, "engine">): boolean => !isFileEngine(db.engine);

const ENGINES: Record<string, string> = { postgres: "PostgreSQL", mysql: "MySQL", sqlite: "SQLite", volume: "Volume" };

/** "PostgreSQL 16", or the engine's own word for one nobody named here. */
export function engineLabel(db: Pick<DatabaseInfo, "engine" | "version">): string {
  const name = ENGINES[db.engine] ?? db.engine;
  return db.version ? `${name} ${db.version}` : name;
}

/** A backup destination: "local:/var/backups" is the machine itself, anything else is a connection ("s3/backups"). */
export const isLocalDestination = (destination: string): boolean => destination.startsWith("local:");

/** "This server: /var/backups", or "Connection s3/backups". */
export function destinationLabel(destination: string): string {
  return isLocalDestination(destination) ? `This server: ${destination.slice("local:".length)}` : `Connection ${destination}`;
}

/** "Newest 7, and nothing older than 30 days". */
export function retentionText(b: Pick<BackupInfo, "keep" | "keep_days">): string {
  return `Newest ${b.keep}${b.keep_days > 0 ? `, and nothing older than ${b.keep_days} days` : ""}`;
}

/** The services of this server that a clone of `target` may copy: the other databases of its engine, the target's own project first. */
export function cloneSources(projects: readonly { services: readonly ServiceView[] }[], target: Ref): { ref: Ref; label: string }[] {
  const engine = projects.flatMap((p) => p.services).find((s) => refKey(s) === refKey(target))?.database?.engine;
  const sources: { ref: Ref; label: string }[] = [];
  for (const p of projects) {
    for (const svc of p.services) {
      if (svc.kind !== "database" || !svc.database || svc.database.engine !== engine || refKey(svc) === refKey(target)) continue;
      const ref = { project: svc.project, service: svc.service, env: svc.env };
      sources.push({ ref, label: refKey(ref) });
    }
  }
  const own = (r: Ref) => (r.project === target.project ? 0 : 1);
  return sources.sort((a, b) => own(a.ref) - own(b.ref) || a.label.localeCompare(b.label));
}

/** The machine's shared PostgreSQL as one badge: what is missing is said as missing, not as a state Docker has. */
export function postgresView(p: Pick<PostgresStatus, "exists" | "state" | "health">): StatusView {
  return p.exists ? containerStatus(p.state, p.health) : POSTGRES_STATES.notCreated;
}

const RUN_TOASTS = {
  backup: { title: "Backup started", label: "View output" },
  restore: { title: "Restore started", label: "View restore" },
  clone: { title: "Clone started", label: "View output" },
} as const;

/** The toast that answers Back up now, a restore or a clone: the run goes on after the answer, so it stays and opens the database's page at the run. */
export function databaseRunToast(serverId: string, ref: Ref, runId: string, kind: keyof typeof RUN_TOASTS): OutcomeToast {
  const { title, label } = RUN_TOASTS[kind];
  return { title, description: refKey(ref), action: { label, href: databaseHref(serverId, ref, runId) }, duration: Number.POSITIVE_INFINITY };
}

const PROOFS: Record<string, string> = { key: "Key proven", restore: "Restore tested", alert: "Alert sent" };

/** A proof's kind in words; a kind nobody named here is shown as the agent wrote it. */
export const proofLabel = (kind: string): string => PROOFS[kind] ?? kind;

/** The proofs that concern one database (the latest of each kind), newest first. The agent records an alert with the zero reference: it is no database's. */
export function proofsOf(proofs: readonly Proof[], ref: Ref): Proof[] {
  return proofs.filter((p) => refKey(p) === refKey(ref)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
