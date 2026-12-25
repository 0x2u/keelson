"use server";

import type { DeployRequest, EnvironmentResult } from "@/contract/types";
import { environmentsHref, projectHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { deletePreview, putPreview } from "@/lib/ops/environments";
import type { ActionOutcome } from "@/lib/ops/outcome";
import { requireSession } from "@/lib/session";

const after = (project: string) => ({ refresh: [{ kind: "project" as const, project }], paths: [projectHref(project), environmentsHref()] });

/** Creates a preview from a template, or deploys into one: what runs is what the template's file says, so it is a deployment, day-to-day work. */
export async function putPreviewAction(serverId: string, project: string, name: string, services: Record<string, DeployRequest>, template?: string): Promise<ActionOutcome<EnvironmentResult>> {
  await requireSession({ role: "deploy", project });
  return runOp(serverId, (ctx) => putPreview(ctx, { project, name, services, template }), after(project));
}

/** Takes a preview down: only removes something. */
export async function deletePreviewAction(serverId: string, project: string, name: string): Promise<ActionOutcome<null>> {
  await requireSession({ role: "deploy", project });
  return runOp(serverId, (ctx) => deletePreview(ctx, { project, name }), after(project));
}
