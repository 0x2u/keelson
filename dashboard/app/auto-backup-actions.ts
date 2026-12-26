"use server";

import { revalidatePath } from "next/cache";
import { record } from "@/lib/auth/record";
import { backupPlan, backUpNow, setBackupPlan } from "@/lib/auto-backup";
import { EVERY, KEEP } from "@/lib/auto-backup-core";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { getServer } from "@/lib/servers";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

/** How the copy that was just tried went. */
function outcome(): ActionOutcome<null> {
  revalidatePath("/settings/backup");
  const error = backupPlan()?.lastError;
  return error ? refusal(error, "unavailable") : { ok: true, value: null };
}

/** Chooses the server that keeps copies of the dashboard's data and makes the first one, or stops them (no server). */
export async function setAutoBackupAction(serverId: string | null, every: string, keep: string): Promise<ActionOutcome<null>> {
  await requireSession();
  if (!EVERY.some((o) => o.value === every) || !KEEP.some((o) => o.value === keep)) return refusal("Choose how often, and how many copies stay.", "invalid");
  const server = typeof serverId === "string" ? getServer(serverId) : null;
  if (serverId !== null && server === null) return refusal("This server was removed meanwhile. Reload.", "not_found");
  const locked = await stepUpError(stepUp.dashboardCopy(), "the automatic copies of the dashboard's database");
  if (locked) return refusal(locked);
  setBackupPlan(server?.id ?? null, Number(every), Number(keep));
  await record("dashboard_backup_plan", server ? `on ${server.name}, every ${every} h` : "off");
  if (server) await backUpNow();
  return outcome();
}

/** Makes a copy now, where the plan says. The server and its key were chosen with an unlock: no other one. */
export async function backUpDashboardAction(): Promise<ActionOutcome<null>> {
  await requireSession();
  await backUpNow();
  return outcome();
}
