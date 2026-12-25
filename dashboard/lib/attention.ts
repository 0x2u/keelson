import "server-only";
import type { DatabaseSync } from "node:sqlite";
import { attentionItems, type Severity } from "@/lib/attention-core";
import { markOf, spentMarks, splitAside, type AsideFor, type AsideMark, type Attention } from "@/lib/attention-aside-core";
import { db } from "@/lib/db";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";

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

/** What needs a look on these servers, and what was put aside. */
export function attention(snapshots: readonly ServerSnapshot[], now: number, database: DatabaseSync = db()): Attention {
  return splitAside(attentionItems(snapshots, now), marks(database), now);
}

/** Puts an item aside as it is now and returns what it says; null when there is no such item any more. */
export function putAside(itemId: string, how: AsideFor, snapshots: readonly ServerSnapshot[], now: number, database: DatabaseSync = db()): string | null {
  const item = attentionItems(snapshots, now).find((i) => i.id === itemId);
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
  for (const id of spentMarks(kept, attentionItems(snapshots, now), snapshots, now)) drop.run(id);
}
