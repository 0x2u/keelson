"use server";

import type { ConfigOutcome } from "@/contract/types";
import { serverHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { patchServerConfig } from "@/lib/ops/server-config";
import { retentionOps, type RetentionDraft } from "@/lib/retention-core";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// What a server keeps: `platform.retention` of its file. Shortening it makes the agent drop history at its next sweep, so the
// edit asks for the unlock like any other edit of the server's file.

/**
 * Saves the retention a form says. `before` is what the form started from: only what differs from it is written, on the
 * `baseHash` of the file the form was shown with (a file changed since is refused, not overwritten).
 */
export async function saveRetentionAction(serverId: string, baseHash: string, before: RetentionDraft, draft: RetentionDraft): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const built = retentionOps(before, draft);
  if (!built.ok) return { ...refusal("Check the values of the form.", "invalid"), issues: Object.entries(built.errors).map(([path, message]) => ({ severity: "error" as const, path, message })) };
  if (built.ops.length === 0) return refusal("Nothing to change.", "invalid");
  const locked = await stepUpError(stepUp.configEdit(built.ops), "change what the server keeps");
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => patchServerConfig(ctx, { ops: built.ops, baseHash, comment: "change the retention" }), { paths: ["/settings/retention", serverHref(serverId)] });
}
