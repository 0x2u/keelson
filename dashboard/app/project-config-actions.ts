"use server";

import type { ConfigOutcome, Op, ProjectDeleted, ValidateResult, VolumePolicy } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { AgentError } from "@/lib/agent-core";
import { projectHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { deleteProject, patchConfig, putConfig, restoreConfig, validateConfig } from "@/lib/ops/config";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { getCredentials } from "@/lib/servers";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// A project's file: the editor's check and save, the history, the declaration of a secret, the deletion of the project.

const refreshing = (project: string) => ({ refresh: [{ kind: "project" as const, project }], paths: [projectHref(project)] });

/** A dry run: the agent's verdict on the text, nothing is written. */
export async function validateProjectConfigAction(serverId: string, project: string, content: string): Promise<ActionOutcome<ValidateResult>> {
  await requireSession();
  return runOp(serverId, (ctx) => validateConfig(ctx, { project, content }), { refresh: [] });
}

/** Saves the whole text of the file. `baseHash` is the hash the editor read: a file changed since is refused, not overwritten. */
export async function saveProjectConfigAction(serverId: string, project: string, content: string, baseHash: string, comment?: string, force?: boolean): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const locked = await stepUpError(stepUp.rawDocument("editor"), `edit the file of ${project}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => putConfig(ctx, { project, content, baseHash, comment, force }), refreshing(project));
}

/** Puts an older version of the file back. */
export async function restoreProjectConfigAction(serverId: string, project: string, version: number, baseHash: string, force?: boolean): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const locked = await stepUpError(stepUp.rawDocument("restore"), `restore version ${version} of ${project}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => restoreConfig(ctx, { project, version, baseHash, force }), refreshing(project));
}

/**
 * Saves a form of a service's pipeline (its triggers, its build, its roll out): the edits the form computed, applied by path
 * so the rest of the file keeps its comments, on the `baseHash` the form was shown with. Only the service's own keys and its
 * environment's triggers can be reached this way.
 */
export async function saveServiceStageAction(serverId: string, project: string, baseHash: string, ref: { service: string; env: string }, stage: string, ops: Op[]): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  if (ops.length === 0) return refusal("Nothing to change.", "invalid");
  const reaches = (o: Op) => (o.path[0] === "services" && o.path[1] === ref.service && o.path.length > 2) || (o.path[0] === "environments" && o.path[1] === ref.env && o.path[2] === "on");
  if (!ops.every(reaches)) return refusal(`These edits reach beyond ${ref.service}.`, "invalid");
  const locked = await stepUpError(stepUp.configEdit(ops), `change the ${stage} of ${ref.service} in ${project}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => patchConfig(ctx, { project, ops, baseHash, comment: `${ref.service}: ${stage}, from the project page` }), refreshing(project));
}

/** Adds a name to the project's `secrets:`, so a value can be set for it. */
export async function declareSecretAction(serverId: string, project: string, baseHash: string, declared: string[], name: string): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const ops: Op[] = [{ op: "set", path: ["secrets"], value: [...declared.filter((d) => d !== name), name] }];
  const locked = await stepUpError(stepUp.configEdit(ops), `declare the secret ${name} in ${project}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => patchConfig(ctx, { project, ops, baseHash, comment: `declare secret ${name}` }), refreshing(project));
}

/** Stops the project's services, removes them and deletes its file. The volumes are kept or deleted as asked: never by default. */
export async function deleteProjectAction(serverId: string, project: string, volumes: VolumePolicy): Promise<ActionOutcome<ProjectDeleted>> {
  await requireSession();
  const locked = await stepUpError(stepUp.projectFileRemoval(project), `delete the project ${project}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => deleteProject(ctx, { project, volumes }), { refresh: [{ kind: "project", project }], paths: ["/projects"] });
}

export type VersionText = { ok: true; content: string } | { ok: false; error: string };

/** Reads the text of one stored version, for the diff a restore would make. */
export async function projectConfigVersionAction(serverId: string, project: string, version: number): Promise<VersionText> {
  await requireSession();
  const server = getCredentials(serverId);
  if (!server) return { ok: false, error: "Unknown server." };
  try {
    const v = await agentFor(server).get("GET /v2/projects/{project}/config/versions/{id}", { params: { project, id: String(version) } });
    return { ok: true, content: v.content ?? "" };
  } catch (err) {
    if (err instanceof AgentError) return { ok: false, error: err.message };
    throw err;
  }
}
