"use server";

import type { ConfigOutcome } from "@/contract/types";
import { serverTabHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { patchServerConfig } from "@/lib/ops/server-config";
import { AGE_RECIPIENT } from "@/lib/service-edit-core";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";
import { backupDefaultsOps, serverBackupSection } from "@/lib/volume-backup-core";
import { serverDocument } from "@/lib/volume-backup-data";

/**
 * Sets the key and destination of the backups that name none: `platform.backups` of the server's file, on the `baseHash` the
 * page was shown with (a file changed since is refused, not overwritten). No key removes the section.
 */
export async function setBackupDefaultsAction(serverId: string, baseHash: string, recipients: string[], destination: string): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const bad = recipients.map((r) => r.trim()).find((r) => r !== "" && !AGE_RECIPIENT.test(r));
  if (bad) return refusal(`Not an age public key (age1…): ${bad}`, "invalid");
  const server = serverBackupSection((await serverDocument(serverId))?.doc);
  if (server && recipients.every((r) => r.trim() === "")) return refusal("The backups of the server itself need a key: turn them off first.", "invalid");
  const ops = backupDefaultsOps(recipients, destination, server);
  const locked = await stepUpError(stepUp.configEdit(ops), "the backup key of the server");
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => patchServerConfig(ctx, { ops, baseHash, comment: "backup key and destination of the server" }), { paths: [serverTabHref(serverId, "settings")] });
}
