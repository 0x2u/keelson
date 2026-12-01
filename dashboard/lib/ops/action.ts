import "server-only";
import { revalidatePath } from "next/cache";
import { refreshServer } from "@/lib/fleet-cache";
import type { Refresh } from "@/lib/fleet-cache-core";
import type { OpsContext } from "@/lib/ops/context";
import { outcome, refusal, type ActionOutcome } from "@/lib/ops/outcome";
import type { OpResult } from "@/lib/ops/result";
import { sessionContext } from "@/lib/ops/session-context";

/**
 * Runs an operation for the signed-in operator on one server and answers the browser. When it worked the fleet cache reads
 * what the operation changed (so the page that re-renders shows it, not the state before) and the pages under `paths` are
 * revalidated. The caller has already checked the session and the unlock: this only builds the context and maps the answer.
 */
export async function runOp<T>(serverId: string, run: (ctx: OpsContext) => Promise<OpResult<T>>, after: { refresh?: Refresh[]; paths?: string[] } = {}): Promise<ActionOutcome<T>> {
  const ctx = await sessionContext(serverId);
  if (!ctx) return refusal("Unknown server.", "not_found");
  const result = await run(ctx);
  if (result.ok) {
    await refreshServer(serverId, after.refresh ?? [{ kind: "all" }]);
    for (const path of after.paths ?? []) revalidatePath(path, "layout");
  }
  return outcome(result);
}
