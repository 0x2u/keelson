"use server";

import type { AdoptResult, Op } from "@/contract/types";
import { projectHref, serverHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { adoptObserved } from "@/lib/ops/observed";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";
import { ADOPT_ENVIRONMENT, type AdoptChoice } from "@/lib/observed-core";

/**
 * Writes a service from an observed container's real state into a project's file. It adds a service to a file that decides what
 * runs, so it needs the unlock like any edit that adds one. `choice.baseHash` is the hash of the project's file the page read:
 * a file changed since is refused, not overwritten.
 */
export async function adoptAction(serverId: string, container: string, choice: AdoptChoice): Promise<ActionOutcome<AdoptResult>> {
  await requireSession();
  const adds: Op[] = [{ op: "add", path: ["services", choice.service] }];
  const locked = await stepUpError(stepUp.configEdit(adds), `adopt ${container} as ${choice.project}/${choice.service}`);
  if (locked) return refusal(locked);
  return runOp(
    serverId,
    (ctx) => adoptObserved(ctx, { container, ref: { project: choice.project, service: choice.service, env: ADOPT_ENVIRONMENT }, baseHash: choice.baseHash }),
    { refresh: [{ kind: "observed" }, { kind: "project", project: choice.project }, { kind: "projects" }], paths: [`${serverHref(serverId)}/observed`, projectHref(choice.project)] },
  );
}
