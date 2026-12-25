"use server";

import type { CleanupRequest, CleanupResult } from "@/contract/types";
import { serverHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { cleanUpDisk } from "@/lib/ops/cleanup";
import type { ActionOutcome } from "@/lib/ops/outcome";
import { requireSession } from "@/lib/session";

/** Removes what the confirmation showed. It takes nothing that runs or that a rollback needs, so it asks for no unlock. */
export async function cleanUpDiskAction(serverId: string, request: CleanupRequest): Promise<ActionOutcome<CleanupResult>> {
  await requireSession();
  return runOp(serverId, (ctx) => cleanUpDisk(ctx, request), { paths: [serverHref(serverId)] });
}
