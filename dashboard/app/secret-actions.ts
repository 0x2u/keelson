"use server";

import type { SecretsResult } from "@/contract/types";
import { projectHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { deleteSecrets, setSecrets } from "@/lib/ops/secrets";
import { scopeProject } from "@/lib/secrets-panel-core";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// Secrets of a project's services: names go in and out, values only go in. A value is never logged, audited or returned.

/** A scope that is not the server's must be the project the page is about: a form of one project cannot write into another's. */
const foreign = (scope: string, project: string): boolean => scope !== "server" && scopeProject(scope) !== project;

export async function setSecretAction(serverId: string, project: string, scope: string, name: string, value: string): Promise<ActionOutcome<SecretsResult>> {
  await requireSession();
  if (foreign(scope, project)) return refusal("That scope is not this project's.", "invalid");
  const locked = await stepUpError(stepUp.secrets(), `set ${name} in ${scope}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => setSecrets(ctx, { scope, set: { [name]: value } }), { refresh: [{ kind: "project", project }], paths: [projectHref(project)] });
}

export async function unsetSecretAction(serverId: string, project: string, scope: string, name: string): Promise<ActionOutcome<SecretsResult>> {
  await requireSession();
  if (foreign(scope, project)) return refusal("That scope is not this project's.", "invalid");
  const locked = await stepUpError(stepUp.secrets(), `unset ${name} in ${scope}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => setSecrets(ctx, { scope, unset: [name] }), { refresh: [{ kind: "project", project }], paths: [projectHref(project)] });
}

/** Deletes every secret of a scope. */
export async function deleteScopeSecretsAction(serverId: string, project: string, scope: string): Promise<ActionOutcome<SecretsResult>> {
  await requireSession();
  if (foreign(scope, project)) return refusal("That scope is not this project's.", "invalid");
  const locked = await stepUpError(stepUp.secrets(), `delete every secret of ${scope}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => deleteSecrets(ctx, { scope }), { refresh: [{ kind: "project", project }], paths: [projectHref(project)] });
}
