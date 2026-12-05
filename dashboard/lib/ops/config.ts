import type { ConfigOutcome, Op, ProjectDeleted, ValidateResult, VolumePolicy } from "@/contract/types";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { fromError, invalid, ok, type OpResult } from "@/lib/ops/result";

// A project's file: check it, write it whole or by edits, put an older version back, delete the project. The file decides what
// runs and where traffic goes, so writing it needs the `config` scope (and the unlock, for the pages). The agent keeps the
// rule that a write names the hash it was made on (`base_hash`): a file changed under the writer is refused with `changed`.

const PROJECT = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const COMMENT_MAX = 500;

const badName = (project: string): OpResult<never> | undefined => (PROJECT.test(project) ? undefined : invalid("project", "That is not a project's name."));
const badComment = (comment: string | undefined): OpResult<never> | undefined => (comment !== undefined && comment.length > COMMENT_MAX ? invalid("comment", `A comment is at most ${COMMENT_MAX} characters.`) : undefined);

export interface ValidateInput {
  project: string;
  /** Exactly one of these: a whole file, or edits to the current one. */
  content?: string;
  ops?: Op[];
}

/** Checks a document without saving it: the verdict is the one a save would get. A dry run: it writes no audit line. */
export async function validateConfig(ctx: OpsContext, input: ValidateInput): Promise<OpResult<ValidateResult>> {
  const bad = badName(input.project);
  if (bad) return bad;
  if ((input.content === undefined) === (input.ops === undefined)) return invalid("content", "Give a document or edits, not both and not neither.");
  try {
    return ok(await ctx.agent.send("POST /v2/projects/{project}/config/validate", { params: { project: input.project }, body: { ...(input.content === undefined ? { ops: input.ops } : { content: input.content }) } }));
  } catch (err) {
    return fromError(err);
  }
}

export interface PutConfigInput {
  project: string;
  content: string;
  /** The hash of the document the change was made on. Absent only to create a project's file. */
  baseHash?: string;
  comment?: string;
  /** Acknowledges the warnings that ask for it (removing a service, changing the proxy). */
  force?: boolean;
  idempotencyKey?: string;
}

/** The write as the agent answered it, with a warning for each other server's copy of the file that could not follow it. */
async function followed(ctx: OpsContext, project: string, baseHash: string | undefined, written: ConfigOutcome, comment: string | undefined): Promise<ConfigOutcome> {
  if (!ctx.followCopies || written.unchanged) return written;
  const warnings = await ctx.followCopies(ctx, project, baseHash, written, comment);
  return warnings.length === 0 ? written : { ...written, issues: [...written.issues, ...warnings] };
}

/** Replaces the whole file. */
export async function putConfig(ctx: OpsContext, input: PutConfigInput): Promise<OpResult<ConfigOutcome>> {
  return audited(
    ctx,
    "config_put",
    input.project,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const bad = badName(input.project) ?? badComment(input.comment);
      if (bad) return bad;
      if (input.content.trim() === "") return invalid("content", "A project's file is not empty: delete the project instead.");
      try {
        const written = await ctx.agent.send("PUT /v2/projects/{project}/config", {
          params: { project: input.project },
          body: { content: input.content, ...(input.baseHash ? { base_hash: input.baseHash } : {}), ...(input.comment ? { comment: input.comment } : {}), ...(input.force ? { force: true } : {}) },
          idempotencyKey: input.idempotencyKey,
        });
        return ok(await followed(ctx, input.project, input.baseHash, written, input.comment));
      } catch (err) {
        return fromError(err);
      }
    },
    (o) => (o.unchanged ? "(unchanged)" : `(version ${o.version})`),
  );
}

export interface PatchConfigInput {
  project: string;
  ops: Op[];
  baseHash: string;
  comment?: string;
  force?: boolean;
  idempotencyKey?: string;
}

/** Edits the file with its comments kept: all or nothing. */
export async function patchConfig(ctx: OpsContext, input: PatchConfigInput): Promise<OpResult<ConfigOutcome>> {
  return audited(
    ctx,
    "config_patch",
    input.project,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const bad = badName(input.project) ?? badComment(input.comment);
      if (bad) return bad;
      if (input.ops.length === 0) return invalid("ops", "Say what to change.");
      try {
        const written = await ctx.agent.send("PATCH /v2/projects/{project}/config", {
          params: { project: input.project },
          body: { ops: input.ops, base_hash: input.baseHash, ...(input.comment ? { comment: input.comment } : {}), ...(input.force ? { force: true } : {}) },
          idempotencyKey: input.idempotencyKey,
        });
        return ok(await followed(ctx, input.project, input.baseHash, written, input.comment));
      } catch (err) {
        return fromError(err);
      }
    },
    (o) => (o.unchanged ? "(unchanged)" : `(version ${o.version})`),
  );
}

export interface RestoreConfigInput {
  project: string;
  /** The version to put back. */
  version: number;
  baseHash: string;
  comment?: string;
  force?: boolean;
  idempotencyKey?: string;
}

/** Puts an older version of the file back, as a new version, under the same guards as a write. */
export async function restoreConfig(ctx: OpsContext, input: RestoreConfigInput): Promise<OpResult<ConfigOutcome>> {
  return audited(
    ctx,
    "config_restore",
    `${input.project} version ${input.version}`,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const bad = badName(input.project) ?? badComment(input.comment);
      if (bad) return bad;
      if (!Number.isInteger(input.version) || input.version < 1) return invalid("version", "That is not a version's number.");
      try {
        const written = await ctx.agent.send("POST /v2/projects/{project}/config/versions/{id}/restore", {
          params: { project: input.project, id: String(input.version) },
          body: { base_hash: input.baseHash, ...(input.comment ? { comment: input.comment } : {}), ...(input.force ? { force: true } : {}) },
          idempotencyKey: input.idempotencyKey,
        });
        return ok(await followed(ctx, input.project, input.baseHash, written, input.comment ?? `restore version ${input.version}`));
      } catch (err) {
        return fromError(err);
      }
    },
    (o) => `(new version ${o.version})`,
  );
}

export interface DeleteProjectInput {
  project: string;
  /** What happens to the project's named volumes. There is no default: data is never deleted by omission. */
  volumes: VolumePolicy;
  idempotencyKey?: string;
}

/** Stops and removes the project's services and deletes its file. */
export async function deleteProject(ctx: OpsContext, input: DeleteProjectInput): Promise<OpResult<ProjectDeleted>> {
  return audited(
    ctx,
    "project_delete",
    `${input.project} (volumes: ${input.volumes})`,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const bad = badName(input.project);
      if (bad) return bad;
      if (input.volumes !== "keep" && input.volumes !== "delete") return invalid("volumes", "Say what to do with the volumes: keep or delete.");
      try {
        return ok(await ctx.agent.send("DELETE /v2/projects/{project}", { params: { project: input.project }, query: { volumes: input.volumes }, idempotencyKey: input.idempotencyKey }));
      } catch (err) {
        return fromError(err);
      }
    },
    (r) => `(${r.stopped.length} stopped)`,
  );
}
