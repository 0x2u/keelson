"use server";

import type { Deployment, Ref } from "@/contract/types";
import { getHandoff } from "@/lib/handoff";
import type { Handoff } from "@/lib/handoff-core";
import { deploymentHref, projectHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { approve, cancel, deploy, promote, reject, retry, rollback } from "@/lib/ops/deployments";
import { deployLatest } from "@/lib/ops/deploy-latest";
import { cancelHandoff } from "@/lib/ops/handoffs";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { deployBodyOf, type DeployMode } from "@/lib/service-view-core";
import { requireSession } from "@/lib/session";

// The deployments' actions of the pages: thin wrappers over lib/ops/deployments, which the operator API and the MCP call too.
// Deploying, rolling back, promoting, cancelling, approving and rejecting are day-to-day work and never need the unlock
// (lib/step-up-core.ts); the agent's own gate (a manual approval) is what guards a production deploy.

const after = (ref: Pick<Ref, "project">, id?: string) => ({ refresh: [{ kind: "project" as const, project: ref.project }], paths: [projectHref(ref.project), ...(id ? [deploymentHref(id)] : [])] });

export async function deployAction(serverId: string, ref: Ref, mode: DeployMode, value: string, branch?: string): Promise<ActionOutcome<Deployment | Handoff>> {
  await requireSession({ role: "deploy", project: ref.project });
  return runOp(serverId, (ctx) => deploy(ctx, { ref, ...deployBodyOf(mode, value), ...(branch ? { branch } : {}) }), after(ref));
}

/** Deploys the newest commit of the branch the project follows: for a project that has no push webhook (no GitHub connection reaches its repository). */
export async function deployLatestAction(serverId: string, ref: Ref): Promise<ActionOutcome<Deployment | Handoff>> {
  await requireSession({ role: "deploy", project: ref.project });
  return runOp(serverId, (ctx) => deployLatest(ctx, { ref }), after(ref));
}

export async function rollbackAction(serverId: string, ref: Ref): Promise<ActionOutcome<Deployment>> {
  await requireSession({ role: "deploy", project: ref.project });
  return runOp(serverId, (ctx) => rollback(ctx, { ref }), after(ref));
}

export async function promoteAction(serverId: string, ref: Ref, to: string): Promise<ActionOutcome<Deployment>> {
  await requireSession({ role: "deploy", project: ref.project });
  return runOp(serverId, (ctx) => promote(ctx, { ref, to }), after(ref));
}

/** The deployment's project is needed to refresh its place in the cache: the page that calls knows it. */
export async function cancelAction(serverId: string, project: string, id: string): Promise<ActionOutcome<Deployment>> {
  await requireSession({ role: "deploy", project });
  return runOp(serverId, (ctx) => cancel(ctx, { id }), after({ project }, id));
}

export async function retryAction(serverId: string, project: string, id: string): Promise<ActionOutcome<Deployment>> {
  await requireSession({ role: "deploy", project });
  return runOp(serverId, (ctx) => retry(ctx, { id }), after({ project }, id));
}

export async function approveAction(serverId: string, project: string, id: string, comment?: string): Promise<ActionOutcome<Deployment>> {
  await requireSession({ role: "deploy", project });
  return runOp(serverId, (ctx) => approve(ctx, { id, comment }), after({ project }, id));
}

export async function rejectAction(serverId: string, project: string, id: string, comment?: string): Promise<ActionOutcome<Deployment>> {
  await requireSession({ role: "deploy", project });
  return runOp(serverId, (ctx) => reject(ctx, { id, comment }), after({ project }, id));
}

/** Stops a build handed to another server that has not reached the serving server yet: the serving server keeps serving what it serves. */
export async function cancelHandoffAction(serverId: string, project: string, id: string): Promise<ActionOutcome<Handoff>> {
  await requireSession({ role: "deploy", project });
  // The id names a build of some project: it must be of the one this account was just checked for.
  if (getHandoff(id)?.project !== project) return refusal("That build no longer exists.", "not_found");
  return runOp(serverId, (ctx) => cancelHandoff(ctx, { id }), { refresh: [{ kind: "project", project }], paths: [projectHref(project)] });
}
