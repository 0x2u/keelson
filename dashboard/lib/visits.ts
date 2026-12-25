import "server-only";
import { db } from "@/lib/db";

/** Looks at the console closer than this are one visit. */
export const VISIT_GAP_MS = 30 * 60_000;

/** Notes that an account looks at the console, and answers when it last had before this visit (milliseconds); null the first time. */
export function lastVisit(accountId: string, now: number = Date.now()): number | null {
  const row = db().prepare("SELECT at, before_at FROM console_visits WHERE account_id = ?").get(accountId);
  const at = row ? Number(row.at) : null;
  const before = at !== null && now - at > VISIT_GAP_MS ? at : typeof row?.before_at === "number" ? row.before_at : null;
  db().prepare("INSERT INTO console_visits (account_id, at, before_at) VALUES (?, ?, ?) ON CONFLICT (account_id) DO UPDATE SET at = excluded.at, before_at = excluded.before_at").run(accountId, now, before);
  return before;
}
