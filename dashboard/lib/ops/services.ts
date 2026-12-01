import type { Action, ServiceView } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { fromError, invalid, ok, type OpResult } from "@/lib/ops/result";
import type { Ref } from "@/contract/types";

// Start, stop and restart a service's container. What runs is what the project's file says: these only move the container
// between running and stopped, so they are day-to-day work (scope `deploy`), like a deployment.

const ACTIONS: readonly Action[] = ["start", "stop", "restart"];

export interface ServiceActionInput {
  ref: Ref;
  action: Action;
  idempotencyKey?: string;
}

/** Starts, stops or restarts the service. The agent refuses what does not apply (a service the file stops cannot be started). */
export async function act(ctx: OpsContext, input: ServiceActionInput): Promise<OpResult<ServiceView>> {
  const { ref, action } = input;
  return audited(ctx, `service_${action}`, `${ref.project}/${ref.service}@${ref.env}`, async () => {
    const refused = requireScope(ctx, "deploy");
    if (refused) return refused;
    if (!ACTIONS.includes(action)) return invalid("action", "An action is start, stop or restart.");
    try {
      return ok(await ctx.agent.send("POST /v2/services/{ref}/actions", { params: { ref: refKey(ref) }, body: { action }, idempotencyKey: input.idempotencyKey }));
    } catch (err) {
      return fromError(err);
    }
  });
}
