import type { ConfigOutcome, Op, ValidateResult } from "@/contract/types";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { fromError, invalid, ok, type OpResult } from "@/lib/ops/result";

// The server's own file (server.yaml): the platform, the proxy, the connections and the notification channels of one server.
// It decides where traffic and alerts go, so writing it needs the `config` scope, like a project's file, and a write names the
// hash it was made on (`base_hash`): a file changed under the writer is refused with `changed`.

const COMMENT_MAX = 500;

const badComment = (comment: string | undefined): OpResult<never> | undefined => (comment !== undefined && comment.length > COMMENT_MAX ? invalid("comment", `A comment is at most ${COMMENT_MAX} characters.`) : undefined);

export interface ValidateServerConfigInput {
  /** Exactly one of these: a whole file, or edits to the current one. */
  content?: string;
  ops?: Op[];
}

/** Checks a document without saving it: the verdict is the one a save would get. A dry run: it writes no audit line. */
export async function validateServerConfig(ctx: OpsContext, input: ValidateServerConfigInput): Promise<OpResult<ValidateResult>> {
  if ((input.content === undefined) === (input.ops === undefined)) return invalid("content", "Give a document or edits, not both and not neither.");
  try {
    return ok(await ctx.agent.send("POST /v2/server/config/validate", { body: { ...(input.content === undefined ? { ops: input.ops } : { content: input.content }) } }));
  } catch (err) {
    return fromError(err);
  }
}

export interface PutServerConfigInput {
  content: string;
  /** The hash of the document the change was made on. */
  baseHash?: string;
  comment?: string;
  /** Acknowledges the warnings that ask for it. */
  force?: boolean;
  idempotencyKey?: string;
}

const detailOf = (o: ConfigOutcome): string => (o.unchanged ? "(unchanged)" : `(version ${o.version})`);

/** Replaces the whole file. */
export async function putServerConfig(ctx: OpsContext, input: PutServerConfigInput): Promise<OpResult<ConfigOutcome>> {
  return audited(
    ctx,
    "server_config_put",
    "server file",
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const bad = badComment(input.comment);
      if (bad) return bad;
      if (input.content.trim() === "") return invalid("content", "The server's file is not empty.");
      try {
        return ok(
          await ctx.agent.send("PUT /v2/server/config", {
            body: { content: input.content, ...(input.baseHash ? { base_hash: input.baseHash } : {}), ...(input.comment ? { comment: input.comment } : {}), ...(input.force ? { force: true } : {}) },
            idempotencyKey: input.idempotencyKey,
          }),
        );
      } catch (err) {
        return fromError(err);
      }
    },
    detailOf,
  );
}

export interface PatchServerConfigInput {
  ops: Op[];
  baseHash: string;
  comment?: string;
  force?: boolean;
  idempotencyKey?: string;
}

/** Edits the file with its comments kept: all or nothing. */
export async function patchServerConfig(ctx: OpsContext, input: PatchServerConfigInput): Promise<OpResult<ConfigOutcome>> {
  return audited(
    ctx,
    "server_config_patch",
    "server file",
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const bad = badComment(input.comment);
      if (bad) return bad;
      if (input.ops.length === 0) return invalid("ops", "Say what to change.");
      try {
        return ok(
          await ctx.agent.send("PATCH /v2/server/config", {
            body: { ops: input.ops, base_hash: input.baseHash, ...(input.comment ? { comment: input.comment } : {}), ...(input.force ? { force: true } : {}) },
            idempotencyKey: input.idempotencyKey,
          }),
        );
      } catch (err) {
        return fromError(err);
      }
    },
    detailOf,
  );
}

export interface RestoreServerConfigInput {
  /** The version to put back. */
  version: number;
  baseHash: string;
  comment?: string;
  force?: boolean;
  idempotencyKey?: string;
}

/** Puts an older version of the file back, as a new version, under the same guards as a write. */
export async function restoreServerConfig(ctx: OpsContext, input: RestoreServerConfigInput): Promise<OpResult<ConfigOutcome>> {
  return audited(
    ctx,
    "server_config_restore",
    `server file version ${input.version}`,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const bad = badComment(input.comment);
      if (bad) return bad;
      if (!Number.isInteger(input.version) || input.version < 1) return invalid("version", "That is not a version's number.");
      try {
        return ok(
          await ctx.agent.send("POST /v2/server/config/versions/{id}/restore", {
            params: { id: String(input.version) },
            body: { base_hash: input.baseHash, ...(input.comment ? { comment: input.comment } : {}), ...(input.force ? { force: true } : {}) },
            idempotencyKey: input.idempotencyKey,
          }),
        );
      } catch (err) {
        return fromError(err);
      }
    },
    (o) => `(new version ${o.version})`,
  );
}
