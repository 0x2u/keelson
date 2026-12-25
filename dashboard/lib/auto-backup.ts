import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import type { Readable } from "node:stream";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import type { DashboardBackup, DashboardBackupParams } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { nextRunAt, type BackupPlan } from "@/lib/auto-backup-core";
import { recordBackup, stageCopy } from "@/lib/dashboard-backup";
import { db } from "@/lib/db";
import { getCredentials } from "@/lib/servers";

// The dashboard's own data, handed to a server that encrypts it with its backup key and stores it with its other backups. The
// master key is not in the copy (lib/dashboard-backup.ts), so what a destination holds is closed twice.

const TICK_MS = 60_000;

export type SendCopy = (serverId: string, params: DashboardBackupParams, body: Readable) => Promise<DashboardBackup>;

const toAgent: SendCopy = (serverId, params, body) => {
  const server = getCredentials(serverId);
  if (!server) throw new Error("the server was removed");
  return agentFor(server).storeDashboardBackup(params, body);
};

interface Row {
  name: string;
  server_id: string | null;
  every_hours: number;
  keep: number;
  last_run_at: number | null;
  last_error: string | null;
  last_ok_at: number | null;
  last_key: string | null;
  last_size: number | null;
  off_server: number | null;
}

const row = () => db().prepare("SELECT * FROM auto_backup WHERE id = 1").get() as unknown as Row | undefined;

export function backupPlan(): BackupPlan | undefined {
  const r = row();
  return (
    r && {
      serverId: r.server_id,
      everyHours: r.every_hours,
      keep: r.keep,
      lastRunAt: r.last_run_at,
      lastError: r.last_error,
      lastOkAt: r.last_ok_at,
      lastKey: r.last_key,
      lastSize: r.last_size,
      offServer: r.off_server === null ? null : r.off_server === 1,
    }
  );
}

/** Says who keeps the copies (null: nobody any more), how often and how many. The name the copies carry never changes. */
export function setBackupPlan(serverId: string | null, everyHours: number, keep: number): void {
  db()
    .prepare(
      `INSERT INTO auto_backup (id, name, server_id, every_hours, keep) VALUES (1, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET server_id = excluded.server_id, every_hours = excluded.every_hours, keep = excluded.keep, last_run_at = NULL, last_error = NULL`,
    )
    .run(`dashboard-${randomBytes(4).toString("hex")}`, serverId, everyHours, keep);
}

const holder = globalThis as unknown as { keelsonAutoBackup?: NodeJS.Timeout; keelsonAutoBackupRun?: Promise<void> };

/** Makes a copy and hands it over; how it went is in the plan. A second call while one runs waits for that one. */
export function backUpNow(send: SendCopy = toAgent, now: number = Date.now()): Promise<void> {
  holder.keelsonAutoBackupRun ??= run(send, now).finally(() => {
    holder.keelsonAutoBackupRun = undefined;
  });
  return holder.keelsonAutoBackupRun;
}

async function run(send: SendCopy, now: number): Promise<void> {
  const plan = row();
  if (!plan?.server_id) return;
  try {
    const stored = await handOver(send, plan.server_id, plan.name, plan.keep);
    db()
      .prepare("UPDATE auto_backup SET last_run_at = ?, last_error = NULL, last_ok_at = ?, last_key = ?, last_size = ?, off_server = ? WHERE id = 1")
      .run(now, now, stored.key, stored.size_bytes, stored.off_server ? 1 : 0);
    recordBackup(now);
  } catch (err) {
    db().prepare("UPDATE auto_backup SET last_run_at = ?, last_error = ? WHERE id = 1").run(now, (err as Error).message);
  }
}

async function handOver(send: SendCopy, serverId: string, name: string, keep: number): Promise<DashboardBackup> {
  const copy = stageCopy();
  try {
    // The digest travels ahead of the body, so the compressed copy is a file first.
    const file = `${copy.file}.gz`;
    const sum = createHash("sha256");
    const digest = new Transform({
      transform(chunk: Buffer, _, done) {
        sum.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(createReadStream(copy.file), createGzip(), digest, createWriteStream(file, { mode: 0o600 }));
    const body = createReadStream(file);
    // A call that fails before it reads leaves nobody to hear that the file is gone.
    body.on("error", () => {});
    try {
      return await send(serverId, { name, sha256: sum.digest("hex"), keep }, body);
    } finally {
      body.destroy();
    }
  } finally {
    copy.remove();
  }
}

export function startAutoBackup(): void {
  if (holder.keelsonAutoBackup) return;
  holder.keelsonAutoBackup = setInterval(() => {
    const plan = backupPlan();
    const due = plan ? nextRunAt(plan) : null;
    if (due !== null && due <= Date.now()) void backUpNow().catch((err: Error) => console.warn(`could not back the dashboard up: ${err.message}`));
  }, TICK_MS);
  holder.keelsonAutoBackup.unref();
}
