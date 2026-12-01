import "server-only";
import type { Ref } from "@/contract/types";
import { db } from "@/lib/db";
import type { DeliveryOutcome } from "@/lib/github-webhook-core";

// What each GitHub delivery did to each service: the table that makes a delivery happen once. A delivery is claimed
// (`pending`) before any work, so two concurrent deliveries cannot both deploy; the run key (the event's own identity: a
// push's commit, a workflow run and its attempt, a pull request's head) makes a second delivery id for the same event the
// same event.

/** How many delivery rows are kept, newest first. */
export const KEEP_DELIVERIES = 500;

export interface DeliveryRow {
  deliveryId: string;
  at: number;
  repo: string;
  branch: string;
  sha: string;
  serverId: string;
  /** The service of the delivery, as a project, a service and an environment (a preview is the environment `pr-<n>`, whose service is `*`: the preview as a whole). */
  project: string;
  service: string;
  env: string;
  outcome: DeliveryOutcome;
  detail: string;
  deploymentId: string | null;
  /** The event the delivery reports; null for rows made without one. */
  runKey: string | null;
}

function toRow(row: Record<string, unknown>): DeliveryRow {
  return {
    deliveryId: String(row.delivery_id),
    at: Number(row.at),
    repo: String(row.repo),
    branch: String(row.branch),
    sha: String(row.sha),
    serverId: String(row.server_id),
    project: String(row.project),
    service: String(row.service),
    env: String(row.env),
    outcome: row.outcome as DeliveryOutcome,
    detail: String(row.detail),
    deploymentId: typeof row.deployment_id === "string" ? row.deployment_id : null,
    runKey: typeof row.run_key === "string" ? row.run_key : null,
  };
}

const COLUMNS = "delivery_id, at, repo, branch, sha, server_id, project, service, env, outcome, detail, deployment_id, run_key";

/** The condition that selects one service of one server, and its parameters. */
const WHERE_REF = "server_id = ? AND project = ? AND service = ? AND env = ?";
const refArgs = (serverId: string, ref: Ref): [string, string, string, string] => [serverId, ref.project, ref.service, ref.env];

/** What is written for a delivery; the run key is optional (rows made without one cannot be matched by event). */
export type DeliveryWrite = Omit<DeliveryRow, "at" | "runKey"> & { runKey?: string | null };

/**
 * How long a `pending` claim blocks others. A claim older than this is a crash or a hang, not work in progress: the longest
 * a handler runs is the sum of its time budgets.
 */
export const PENDING_STALE_MS = 2 * 60 * 1000;

/** What an earlier attempt of this delivery did to this service, or null when it was never evaluated. */
export function findDelivery(deliveryId: string, serverId: string, ref: Ref): DeliveryRow | null {
  const row = db().prepare(`SELECT ${COLUMNS} FROM webhook_deliveries WHERE delivery_id = ? AND ${WHERE_REF}`).get(deliveryId, ...refArgs(serverId, ref));
  return row ? toRow(row) : null;
}

const UPSERT = `INSERT INTO webhook_deliveries (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(delivery_id, server_id, project, service, env) DO UPDATE SET
    at = excluded.at, repo = excluded.repo, branch = excluded.branch, sha = excluded.sha,
    outcome = excluded.outcome, detail = excluded.detail, deployment_id = excluded.deployment_id, run_key = excluded.run_key`;

/** A recorded outcome replaces the row only if that cannot lose a deployment: `deployed` stays. */
const GUARD = ` WHERE webhook_deliveries.outcome <> 'deployed'`;

function write(row: DeliveryWrite, now: number, guarded: boolean): number {
  const result = db()
    .prepare(UPSERT + (guarded ? GUARD : ""))
    .run(row.deliveryId, now, row.repo, row.branch, row.sha, row.serverId, row.project, row.service, row.env, row.outcome, row.detail, row.deploymentId, row.runKey ?? null);
  return Number(result.changes);
}

function prune(): void {
  db()
    .prepare("DELETE FROM webhook_deliveries WHERE id NOT IN (SELECT id FROM webhook_deliveries ORDER BY at DESC, id DESC LIMIT ?)")
    .run(KEEP_DELIVERIES);
}

export type Claim = { claimed: true } | { claimed: false; existing: DeliveryRow };

/**
 * Claims a service for a delivery before any work is done: writes a `pending` row, or reports the row of whoever got there
 * first. Blocked by a `deployed` row for the same delivery id or event (a redelivery, or a new delivery id for the same
 * run), and by a fresh `pending` row for the same delivery id, event or commit. Failed and skipped rows, and stale pending
 * ones, are taken over. Check and write are one transaction, so concurrent deliveries (in this process or another) cannot
 * both win.
 */
export function claimDelivery(row: Omit<DeliveryWrite, "outcome" | "detail" | "deploymentId">, now = Date.now()): Claim {
  const conn = db();
  conn.exec("BEGIN IMMEDIATE");
  try {
    const runKey = row.runKey ?? null;
    const rows = conn
      .prepare(`SELECT ${COLUMNS} FROM webhook_deliveries WHERE ${WHERE_REF} AND (delivery_id = ? OR sha = ? OR (? IS NOT NULL AND run_key = ?)) ORDER BY at DESC, id DESC`)
      .all(...refArgs(row.serverId, row), row.deliveryId, row.sha, runKey, runKey)
      .map(toRow);
    const blocker = rows.find((r) => {
      if (r.outcome === "pending") return now - r.at < PENDING_STALE_MS;
      if (r.outcome !== "deployed") return false;
      return r.deliveryId === row.deliveryId || (runKey !== null && r.runKey === runKey);
    });
    if (blocker) {
      conn.exec("COMMIT");
      return { claimed: false, existing: blocker };
    }
    write({ ...row, outcome: "pending", detail: "being handled", deploymentId: null }, now, false);
    conn.exec("COMMIT");
    prune();
    return { claimed: true };
  } catch (err) {
    conn.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Records the outcome of a delivery for a service and returns the row as stored. GitHub's "Redeliver" reuses the delivery
 * id: the new outcome replaces the old row, except that a `deployed` row is never replaced (the stored row is returned then).
 * Keeps only the newest KEEP_DELIVERIES rows.
 */
export function recordDelivery(row: DeliveryWrite, now = Date.now()): DeliveryRow {
  const changes = write(row, now, true);
  if (changes > 0) prune();
  return findDelivery(row.deliveryId, row.serverId, row)!;
}

/** The latest deliveries that concerned a service, newest first. */
export function recentDeliveries(serverId: string, ref: Ref, limit = 10): DeliveryRow[] {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM webhook_deliveries WHERE ${WHERE_REF} ORDER BY at DESC, id DESC LIMIT ?`)
    .all(...refArgs(serverId, ref), limit)
    .map(toRow);
}

/** The latest deliveries that concerned the previews of a project (its environments `pr-<n>`), newest first. */
export function recentPreviewDeliveries(serverId: string, project: string, limit = 10): DeliveryRow[] {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM webhook_deliveries WHERE server_id = ? AND project = ? AND env GLOB 'pr-[0-9]*' AND substr(env, 4) NOT GLOB '*[^0-9]*' ORDER BY at DESC, id DESC LIMIT ?`)
    .all(serverId, project, limit)
    .map(toRow);
}
