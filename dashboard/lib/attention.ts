import "server-only";
import type { DatabaseSync } from "node:sqlite";
import { attentionItems, type DashboardFacts, type Severity } from "@/lib/attention-core";
import { markOf, spentMarks, splitAside, type AsideFor, type AsideMark, type Attention } from "@/lib/attention-aside-core";
import { db } from "@/lib/db";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { siteChecks } from "@/lib/site-watch";

// "Needs attention" as the operator sees it: the rules of lib/attention-core over what the servers say, without what was put
// aside. Every page that gives a verdict reads it here, so none counts an item that another one hides.

interface MarkRow {
  item_id: string;
  severity: Severity;
  since: string | null;
  until: number | null;
}

const marks = (database: DatabaseSync): AsideMark[] =>
  (database.prepare("SELECT item_id, severity, since, until FROM attention_aside").all() as unknown as MarkRow[]).map((r) => ({ itemId: r.item_id, severity: r.severity, since: r.since, until: r.until }));

/** The latest thing asked of each service, when it is one that came to nothing (a push that was refused, a build made elsewhere that failed), and what visitors get of the sites. */
function facts(database: DatabaseSync): DashboardFacts {
  const text = (v: unknown): string => (typeof v === "string" ? v : "");
  const refOf = (r: Record<string, unknown>) => ({ project: text(r.project), service: text(r.service), env: text(r.env) });
  return {
    sites: siteChecks(database),
    refused: database
      .prepare(
        `SELECT server_id, project, service, env, sha, branch, detail, at FROM webhook_deliveries AS d WHERE outcome = 'failed' AND service <> '*'
         AND NOT EXISTS (SELECT 1 FROM webhook_deliveries AS l WHERE l.server_id = d.server_id AND l.project = d.project AND l.service = d.service AND l.env = d.env AND (l.at > d.at OR (l.at = d.at AND l.id > d.id)))
         AND NOT EXISTS (SELECT 1 FROM handoffs AS h WHERE h.serving_server_id = d.server_id AND h.project = d.project AND h.service = d.service AND h.env = d.env AND h.created_at > d.at)`,
      )
      .all()
      .map((r) => ({ serverId: text(r.server_id), ref: refOf(r), sha: text(r.sha), branch: text(r.branch), detail: text(r.detail), at: Number(r.at) })),
    builds: database
      .prepare(
        `SELECT id, serving_server_id, project, service, env, sha, builder_server_name, builder_deployment_id, error, updated_at FROM handoffs AS h WHERE status = 'failed'
         AND NOT EXISTS (SELECT 1 FROM handoffs AS l WHERE l.serving_server_id = h.serving_server_id AND l.project = h.project AND l.service = h.service AND l.env = h.env AND l.status <> 'cancelled' AND l.created_at > h.created_at)`,
      )
      .all()
      .map((r) => ({ id: text(r.id), serverId: text(r.serving_server_id), ref: refOf(r), sha: text(r.sha), builder: text(r.builder_server_name), ...(r.builder_deployment_id ? { builderDeploymentId: text(r.builder_deployment_id) } : {}), error: text(r.error), at: Number(r.updated_at) })),
  };
}

/** What needs a look on these servers, and what was put aside. */
export function attention(snapshots: readonly ServerSnapshot[], now: number, database: DatabaseSync = db()): Attention {
  return splitAside(attentionItems(snapshots, now, facts(database)), marks(database), now);
}

/** Puts an item aside as it is now and returns what it says; null when there is no such item any more. */
export function putAside(itemId: string, how: AsideFor, snapshots: readonly ServerSnapshot[], now: number, database: DatabaseSync = db()): string | null {
  const item = attentionItems(snapshots, now, facts(database)).find((i) => i.id === itemId);
  if (!item) return null;
  const m = markOf(item, how, now);
  database
    .prepare("INSERT INTO attention_aside (item_id, severity, since, until) VALUES (?, ?, ?, ?) ON CONFLICT (item_id) DO UPDATE SET severity = excluded.severity, since = excluded.since, until = excluded.until")
    .run(m.itemId, m.severity, m.since, m.until);
  return item.message;
}

export function putBack(itemId: string, database: DatabaseSync = db()): boolean {
  return database.prepare("DELETE FROM attention_aside WHERE item_id = ?").run(itemId).changes > 0;
}

/** Drops the marks that have done their job. Called at every change of the fleet, so an item that ended and comes back shows, even when nobody was looking. */
export function settleAside(snapshots: readonly ServerSnapshot[], now: number, database: DatabaseSync = db()): void {
  const kept = marks(database);
  if (kept.length === 0) return;
  const drop = database.prepare("DELETE FROM attention_aside WHERE item_id = ?");
  for (const id of spentMarks(kept, attentionItems(snapshots, now, facts(database)), snapshots, now)) drop.run(id);
}
