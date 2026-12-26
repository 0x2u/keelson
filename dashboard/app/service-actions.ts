"use server";

import type { Action, Ref, ServiceView } from "@/contract/types";
import { projectHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import type { ActionOutcome } from "@/lib/ops/outcome";
import { act } from "@/lib/ops/services";
import { requireSession } from "@/lib/session";

/** Starts, stops or restarts a service's container: it only moves what the file declares between running and stopped, so it is day-to-day work. */
export async function serviceAction(serverId: string, ref: Ref, action: Action): Promise<ActionOutcome<ServiceView>> {
  await requireSession({ role: "deploy", project: ref.project });
  return runOp(serverId, (ctx) => act(ctx, { ref, action }), { refresh: [{ kind: "project", project: ref.project }], paths: [projectHref(ref.project)] });
}
