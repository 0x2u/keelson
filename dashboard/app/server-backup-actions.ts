"use server";

import type { ConfigOutcome, RecoveryDrill, ServerBackupRun, ServerRestore } from "@/contract/types";
import { scheduleError } from "@/lib/cron-describe";
import { serverHref, serverTabHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { backUpServer, restoreServer, startRecoveryDrill } from "@/lib/ops/server-backup";
import { patchServerConfig } from "@/lib/ops/server-config";
import { OFF, serverBackupOps } from "@/lib/server-backup-core";
import { recoveryDrill } from "@/lib/server-data";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";
import { serverBackupSection } from "@/lib/volume-backup-core";
import { serverDocument } from "@/lib/volume-backup-data";

/** Sets how often the server is backed up, or turns it off: `platform.backups.server` of its file. */
export async function setServerBackupAction(serverId: string, baseHash: string, schedule: string): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const wrong = schedule === OFF ? null : scheduleError(schedule);
  if (wrong) return refusal(wrong, "invalid");
  const ops = serverBackupOps(schedule, serverBackupSection((await serverDocument(serverId))?.doc) !== undefined);
  const locked = await stepUpError(stepUp.configEdit(ops), "the backups of the server");
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => patchServerConfig(ctx, { ops, baseHash, comment: "backups of the server itself" }), { paths: [serverTabHref(serverId, "settings")] });
}

/** Backs the server up now. It makes a copy, encrypted to the keys its file names, and changes nothing: no unlock. */
export async function backUpServerAction(serverId: string): Promise<ActionOutcome<ServerBackupRun>> {
  await requireSession();
  return runOp(serverId, backUpServer, { refresh: [], paths: [serverTabHref(serverId, "settings")] });
}

/** Opens a backup and says what restoring it changes. Nothing is written, and no value of a secret comes back: no unlock. */
export async function readServerBackupAction(serverId: string, backup: string, identity: string): Promise<ActionOutcome<ServerRestore>> {
  await requireSession();
  return runOp(serverId, (ctx) => restoreServer(ctx, { backup, identity, apply: false }), { refresh: [] });
}

/** Puts a backup back: the server's file, the projects and the secrets it holds. */
export async function restoreServerAction(serverId: string, backup: string, identity: string): Promise<ActionOutcome<ServerRestore>> {
  await requireSession();
  const locked = await stepUpError(stepUp.serverRestore(), "restore the server");
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => restoreServer(ctx, { backup, identity, apply: true }), { paths: [serverHref(serverId), "/projects"] });
}

/** Starts a recovery drill. Nothing in place is touched: no unlock. */
export async function startRecoveryDrillAction(serverId: string, identity: string): Promise<ActionOutcome<RecoveryDrill>> {
  await requireSession();
  return runOp(serverId, (ctx) => startRecoveryDrill(ctx, { identity }), { refresh: [] });
}

/** How the drill goes. */
export async function recoveryDrillAction(serverId: string): Promise<ActionOutcome<RecoveryDrill>> {
  await requireSession();
  const drill = await recoveryDrill(serverId);
  return drill.data ? { ok: true, value: drill.data } : refusal(drill.error ?? "The server does not answer.", "unreachable");
}
