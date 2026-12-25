"use server";

import type { JobRun, Ref } from "@/contract/types";
import { jobHref, jobsHref } from "@/lib/job-view-core";
import { runOp } from "@/lib/ops/action";
import { runJob } from "@/lib/ops/jobs";
import type { ActionOutcome } from "@/lib/ops/outcome";
import { requireSession } from "@/lib/session";

/** Runs a job now, outside its schedule. It does what the project's file says it does, so it is day-to-day work and needs no unlock. */
export async function runJobAction(serverId: string, ref: Ref): Promise<ActionOutcome<JobRun>> {
  await requireSession({ role: "deploy", project: ref.project });
  return runOp(serverId, (ctx) => runJob(ctx, { ref }), { refresh: [{ kind: "project", project: ref.project }], paths: [jobsHref(serverId), jobHref(serverId, ref)] });
}
