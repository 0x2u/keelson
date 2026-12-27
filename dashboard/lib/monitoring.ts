import "server-only";
import type { DatabaseSync } from "node:sqlite";
import { db } from "@/lib/db";
import { parseBoard, type Widget } from "@/lib/monitoring-core";

/** The panels an account chose; null while it has the page as it comes. */
export function savedBoard(accountId: string, database: DatabaseSync = db()): Widget[] | null {
  const row = database.prepare("SELECT widgets FROM monitoring_boards WHERE account_id = ?").get(accountId);
  return row ? parseBoard(JSON.parse(String(row.widgets))) : null;
}

/** Keeps the panels of an account; null gives it back the page as it comes. */
export function saveBoard(accountId: string, board: readonly Widget[] | null, database: DatabaseSync = db()): void {
  if (board === null) database.prepare("DELETE FROM monitoring_boards WHERE account_id = ?").run(accountId);
  else database.prepare("INSERT INTO monitoring_boards (account_id, widgets) VALUES (?, ?) ON CONFLICT (account_id) DO UPDATE SET widgets = excluded.widgets").run(accountId, JSON.stringify(board));
}
