"use server";

import type { ConfigOutcome, Op, ProjectDeleted, ValidateResult, VolumePolicy } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { AgentError } from "@/lib/agent-core";
import { projectHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { deploy } from "@/lib/ops/deployments";
import { deleteProject, patchConfig, putConfig, restoreConfig, validateConfig } from "@/lib/ops/config";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { setSecrets } from "@/lib/ops/secrets";
import { loadSecrets } from "@/lib/project-data";
import { projectDocument } from "@/lib/project-pipeline-data";
import { databaseOps, databaseUsers } from "@/lib/managed-database-core";
import { redisOps, redisUsers } from "@/lib/redis-core";
import { reviewFix } from "@/lib/review-fix-core";
import { passwordScopes, type PasswordWrite } from "@/lib/routes-edit-core";
import { getCredentials } from "@/lib/servers";
import { serviceNames, type BackupTarget } from "@/lib/service-edit-core";
import { requireSession } from "@/lib/session";
import { isMap, list } from "@/lib/stage-edit-core";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// A project's file: the editor's check and save, the forms of its page, the history, the declaration of a secret, a new
// service, the deletion of the project.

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

/** Applies one advice of the review to the project's file: the button beside it. */
export async function applyReviewFixAction(serverId: string, project: string, rule: string, service?: string): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const fix = reviewFix(rule);
  if (!fix) return refusal("The review has no button for this.", "invalid");
  const file = await projectDocument(serverId, project);
  if (!isMap(file?.doc)) return refusal("The project file could not be read.", "unreachable");
  const ops = fix.ops(file.doc, service);
  if (ops.length === 0) return refusal("There is nothing left to change here: edit the file for what an environment sets itself.", "invalid");
  const locked = await stepUpError(stepUp.configEdit(ops), `apply the advice of the review in ${project}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => patchConfig(ctx, { project, ops, baseHash: file.hash, comment: `${rule}, from the review` }), refreshing(project));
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
  await requireSession({ role: "read", project });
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

/**
 * Saves a form of the Routes tab: the edits of one route (or its removal, or a new one) applied by path, on the `baseHash`
 * the form was shown with. Only the project's routes and an environment's own routes can be reached this way: an insert
 * adds to such a list, the other edits reach into one of its routes, never the list as a whole.
 */
export async function saveRoutesAction(serverId: string, project: string, baseHash: string, what: string, ops: Op[], passwords: PasswordWrite[] = []): Promise<ActionOutcome<Pick<ConfigOutcome, "issues">>> {
  await requireSession();
  if (ops.length === 0 && passwords.length === 0) return refusal("Nothing to change.", "invalid");
  const reaches = (o: Op) => {
    const p = o.path;
    const list = p[0] === "routes" ? 1 : p[0] === "environments" && typeof p[1] === "string" && p[2] === "routes" ? 3 : 0;
    return list > 0 && (o.op === "insert" ? p.length === list : p.length > list && typeof p[list] === "number");
  };
  if (!ops.every(reaches)) return refusal("These edits reach beyond the routes.", "invalid");
  const locked =
    (ops.length > 0 ? await stepUpError(stepUp.configEdit(ops), `change the routes of ${project}`) : null) ??
    (passwords.length > 0 ? await stepUpError(stepUp.secrets(), `set the passwords of a route of ${project}`) : null);
  if (locked) return refusal(locked);

  // A value is only accepted for a declared name, and a route may only name a declared secret: the new names are declared
  // by the same edit as the route. Until the values are stored the route is closed, never open.
  const edits = [...ops];
  if (passwords.length > 0) {
    const file = await projectDocument(serverId, project);
    if (!file || !isMap(file.doc)) return refusal(`The file of ${project} cannot be read.`, "invalid");
    const declared = list(file.doc.secrets);
    const added = passwords.map((p) => p.secret).filter((name) => !declared.includes(name));
    if (added.length > 0) edits.unshift({ op: "set", path: ["secrets"], value: [...declared, ...added] });
  }
  let issues: ConfigOutcome["issues"] = [];
  if (edits.length > 0) {
    const saved = await runOp(serverId, (ctx) => patchConfig(ctx, { project, ops: edits, baseHash, comment: `routes: ${what}, from the project page` }), refreshing(project));
    if (!saved.ok || passwords.length === 0) return saved;
    issues = saved.value.issues;
  }
  const held = await loadSecrets(serverId, project);
  const scopes = new Map<string, Record<string, string>>();
  for (const { secret, value } of passwords) {
    for (const scope of passwordScopes(project, secret, held)) scopes.set(scope, { ...scopes.get(scope), [secret]: value });
  }
  for (const [scope, set] of scopes) {
    const stored = await runOp(serverId, (ctx) => setSecrets(ctx, { scope, set }), refreshing(project));
    if (!stored.ok) {
      const saved = edits.length > 0 ? "The route is saved, but its password was not stored, so it stays closed until it is. " : "";
      return { ...stored, error: `${saved}${stored.error}` };
    }
  }
  return { ok: true, value: { issues } };
}

/**
 * Adds a service to the project's file: one `set` of `services.<name>`, on the `baseHash` the dialog was shown with. The
 * name must be new: a service already written under it is refused here rather than replaced, since a set would overwrite it.
 */
export async function addServiceAction(serverId: string, project: string, baseHash: string, name: string, value: Record<string, unknown>): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  if (!isMap(value) || typeof value.kind !== "string") return refusal("A service needs a kind.", "invalid");
  const file = await projectDocument(serverId, project);
  if (!file) return refusal(`The file of ${project} cannot be read.`, "invalid");
  if (serviceNames(file.doc).includes(name)) return refusal(`${project} already has a service named ${name}.`, "invalid");
  const ops: Op[] = [{ op: "set", path: ["services", name], value }];
  const locked = await stepUpError(stepUp.configEdit(ops), `add the service ${name} to ${project}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => patchConfig(ctx, { project, ops, baseHash, comment: `add ${value.kind} service ${name}, from the project page` }), refreshing(project));
}

/** Adds a managed database to the project, gives its URL to `users` and creates it. The services that use it read the address when they are deployed next. */
export async function addDatabaseAction(serverId: string, project: string, baseHash: string, name: string, value: Record<string, unknown>, users: string[]): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  if (!isMap(value) || value.kind !== "database" || value.managed !== true) return refusal("Not a managed database.", "invalid");
  const file = await projectDocument(serverId, project);
  if (!file) return refusal(`The file of ${project} cannot be read.`, "invalid");
  if (serviceNames(file.doc).includes(name)) return refusal(`${project} already has a service named ${name}.`, "invalid");
  const free = databaseUsers(file.doc);
  const unknown = users.find((u) => !free.includes(u));
  if (unknown !== undefined) return refusal(`${unknown} cannot be given a database: it is no program, or has a DATABASE_URL already.`, "invalid");
  const ops = databaseOps(file.doc, name, value, users);
  const locked = await stepUpError(stepUp.configEdit(ops), `add a database to ${project}`);
  if (locked) return refusal(locked);
  return runOp(
    serverId,
    async (ctx) => {
      const written = await patchConfig(ctx, { project, ops, baseHash, comment: `add the database ${name}, from the project page` });
      // A creation that fails is told by the page: the service is in the file.
      if (written.ok) await deploy(ctx, { ref: { project, service: name, env: "production" }, trigger: "manual" });
      return written;
    },
    refreshing(project),
  );
}

/** Adds a Redis to the project, gives its address to `users` and starts it. The services that use it read the address when they are deployed next. */
export async function addRedisAction(serverId: string, project: string, baseHash: string, name: string, users: string[], backup?: BackupTarget): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const file = await projectDocument(serverId, project);
  if (!file) return refusal(`The file of ${project} cannot be read.`, "invalid");
  if (serviceNames(file.doc).includes(name)) return refusal(`${project} already has a service named ${name}.`, "invalid");
  const free = redisUsers(file.doc);
  const unknown = users.find((u) => !free.includes(u));
  if (unknown !== undefined) return refusal(`${unknown} cannot be given a Redis: it is no program, or has a REDIS_URL already.`, "invalid");
  const ops = redisOps(file.doc, name, users, backup);
  const locked = await stepUpError(stepUp.configEdit(ops), `add a Redis to ${project}`);
  if (locked) return refusal(locked);
  return runOp(
    serverId,
    async (ctx) => {
      const written = await patchConfig(ctx, { project, ops, baseHash, comment: `add the Redis ${name}, from the project page` });
      // A start that fails is told by the page: the service is in the file.
      if (written.ok) await deploy(ctx, { ref: { project, service: name, env: "production" }, trigger: "manual" });
      return written;
    },
    refreshing(project),
  );
}
