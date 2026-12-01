import type { JobRun, Ref } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { fromError, invalid, ok, type OpResult } from "@/lib/ops/result";

// Running a job now, outside its schedule. A job runs what its project's file says, so it is day-to-day work (scope `deploy`);
// the agent refuses a job that is switched off or already running.

const NOTE_MAX = 500;

export interface RunJobInput {
  ref: Ref;
  /** Kept in the agent's audit log with the request. */
  note?: string;
  idempotencyKey?: string;
}

/** Starts a run of the job and returns it; the run goes on after the answer. */
export async function runJob(ctx: OpsContext, input: RunJobInput): Promise<OpResult<JobRun>> {
  return audited(
    ctx,
    "job_run",
    `${input.ref.project}/${input.ref.service}@${input.ref.env}`,
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      if (input.note !== undefined && input.note.length > NOTE_MAX) return invalid("note", `A note is at most ${NOTE_MAX} characters.`);
      try {
        return ok(await ctx.agent.send("POST /v2/services/{ref}/runs", { params: { ref: refKey(input.ref) }, body: input.note ? { note: input.note } : {}, idempotencyKey: input.idempotencyKey }));
      } catch (err) {
        return fromError(err);
      }
    },
    (run) => `(run ${run.id})`,
  );
}
