import { HANDOFF_ID, type Handoff } from "@/lib/handoff-core";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { failure, invalid, type OpResult } from "@/lib/ops/result";

// The operations on the handoffs of builds (lib/handoff.ts): the one a person can do. Starting one is a deploy of a commit
// (lib/ops/deployments.ts); where one is and how it ended is read from the dashboard's own database.

export interface CancelHandoffInput {
  id: string;
}

/** Stops a handoff that is building or transferring: the build on the builder is cancelled, nothing reaches the serving server, which keeps serving what it served. */
export async function cancelHandoff(ctx: OpsContext, input: CancelHandoffInput): Promise<OpResult<Handoff>> {
  return audited(ctx, "handoff_cancel", `handoff ${input.id}`, async () => {
    const refused = requireScope(ctx, "deploy");
    if (refused) return refused;
    if (!HANDOFF_ID.test(input.id)) return invalid("id", "That is not a handoff id.");
    if (!ctx.handoff) return failure("conflict", "This caller cannot cancel a handoff.", 409);
    return ctx.handoff.cancel(input.id, ctx.server);
  });
}
