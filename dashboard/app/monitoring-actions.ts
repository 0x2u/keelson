"use server";

import { ANY_PROJECT, type Need } from "@/lib/accounts-core";
import { MAX_LOGS, MAX_WIDGETS, parseBoard, type Widget } from "@/lib/monitoring-core";
import { saveBoard } from "@/lib/monitoring";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { requireSession } from "@/lib/session";

// What an account has on its monitoring page. It changes what that account looks at and nothing else, so it needs the session
// and neither the unlock nor an audit entry. What a panel is about is checked when it is drawn, against what the account sees.

/** Each account has its own page. */
const OWN: Need = { role: "read", project: ANY_PROJECT };

/** Keeps the panels of the account; null gives back the page as it comes. */
export async function saveMonitoringAction(widgets: Widget[] | null): Promise<ActionOutcome<null>> {
  const account = await requireSession(OWN);
  const board = widgets === null ? null : parseBoard(widgets);
  if (widgets !== null && board === null) return refusal(`The page was not saved: it holds ${MAX_WIDGETS} panels at most, ${MAX_LOGS} of them live logs.`, "invalid");
  saveBoard(account.id, board);
  return { ok: true, value: null };
}
