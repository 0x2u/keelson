import type { ExploreRows, ExploreRowsRequest, JobRun, KeyCheck, Ref, RestoreStarted, RestoreTest, RestoreTestStarted, RotatePasswordResult } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { keyInput, TARGET_PATTERN } from "@/lib/database-restore-core";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { failure, fromError, invalid, ok, type OpResult } from "@/lib/ops/result";

// What a database service is asked to do besides being deployed: back up, restore, prove a backup, copy another database over it,
// change its password. The age secret key a restore or a proof needs travels to the agent and is never audited, never in an
// error and never in a return value: the audit subject names the database and the backup, nothing else. Backups and proofs
// are day-to-day work (scope `deploy`); what overwrites data or changes a credential (a clone, a rotation) needs `config`.

const subjectOf = (r: Ref): string => `${r.project}/${r.service}@${r.env}`;
const NOTE_MAX = 500;

/** The age secret key in what the caller gave, or the refusal. */
function identityOf(pasted: string): { identity: string } | { refusal: OpResult<never> } {
  const key = keyInput(pasted);
  return key.problem === undefined ? { identity: key.identity } : { refusal: invalid("identity", key.problem) };
}

export interface BackupInput {
  ref: Ref;
  note?: string;
  idempotencyKey?: string;
}

/** Backs the database up now, to all its destinations. The agent refuses while a restore or another backup is going. */
export async function backupDatabase(ctx: OpsContext, input: BackupInput): Promise<OpResult<JobRun>> {
  return audited(
    ctx,
    "database_backup",
    subjectOf(input.ref),
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      if (input.note !== undefined && input.note.length > NOTE_MAX) return invalid("note", `A note is at most ${NOTE_MAX} characters.`);
      try {
        return ok(await ctx.agent.send("POST /v2/services/{ref}/backups", { params: { ref: refKey(input.ref) }, body: input.note ? { note: input.note } : {}, idempotencyKey: input.idempotencyKey }));
      } catch (err) {
        return fromError(err);
      }
    },
    (run) => `(run ${run.id})`,
  );
}

export interface RestoreInput {
  ref: Ref;
  /** The key of the backup to restore. */
  backup: string;
  /** The age secret key, or a key file. */
  identity: string;
  /** The database to restore into; absent: a new "<database>_restore_<date>". */
  target?: string;
  /** Restore over the live database: needs `confirm` to be its name. */
  overwrite?: boolean;
  confirm?: string;
  idempotencyKey?: string;
}

/** Restores a backup into a new database, or over the live one when the caller says so and names it. */
export async function restoreDatabase(ctx: OpsContext, input: RestoreInput): Promise<OpResult<RestoreStarted>> {
  return audited(
    ctx,
    "database_restore",
    `${subjectOf(input.ref)} from ${input.backup}${input.overwrite ? " over the live database" : ""}`,
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      if (input.backup.trim() === "") return invalid("backup", "Choose the backup to restore.");
      const key = identityOf(input.identity);
      if ("refusal" in key) return key.refusal;
      // The live database is called as its server has it, such as shop-db: that rule is for a name to create.
      const live = input.overwrite === true && input.target === input.confirm;
      if (!live && input.target !== undefined && input.target !== "" && !TARGET_PATTERN.test(input.target)) return invalid("target", "A database's name has letters, digits and underscores, and does not start with a digit.");
      if (input.overwrite && (input.confirm ?? "") === "") return invalid("confirm", "Restoring over the live database needs its name as the confirmation.");
      try {
        return ok(
          await ctx.agent.send("POST /v2/services/{ref}/restore", {
            params: { ref: refKey(input.ref) },
            body: {
              backup: input.backup,
              identity: key.identity,
              ...(input.target ? { target: input.target } : {}),
              ...(input.overwrite ? { overwrite: true, confirm: input.confirm } : {}),
            },
            idempotencyKey: input.idempotencyKey,
            redact: [key.identity],
          }),
        );
      } catch (err) {
        return fromError(err);
      }
    },
    (r) => `(into ${r.target}, run ${r.run_id})`,
  );
}

export interface RestoreTestInput {
  ref: Ref;
  /** The key of the backup to test; absent: the newest scheduled one. */
  backup?: string;
  identity: string;
  idempotencyKey?: string;
}

/** Restores a backup into a scratch database, compares it with the live one and drops it: the proof that a backup restores. */
export async function restoreTest(ctx: OpsContext, input: RestoreTestInput): Promise<OpResult<RestoreTestStarted>> {
  return audited(
    ctx,
    "database_restore_test",
    subjectOf(input.ref),
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      const key = identityOf(input.identity);
      if ("refusal" in key) return key.refusal;
      try {
        return ok(
          await ctx.agent.send("POST /v2/services/{ref}/restore-test", {
            params: { ref: refKey(input.ref) },
            body: { identity: key.identity, ...(input.backup ? { backup: input.backup } : {}) },
            idempotencyKey: input.idempotencyKey,
            redact: [key.identity],
          }),
        );
      } catch (err) {
        return fromError(err);
      }
    },
    (r) => `(test ${r.test_id})`,
  );
}

export interface VerifyKeyInput {
  ref: Ref;
  identity: string;
  backup?: string;
  idempotencyKey?: string;
}

/** Checks that a secret key opens a backup. A key that does not is an answer (`ok: false`), not an error. */
export async function verifyKey(ctx: OpsContext, input: VerifyKeyInput): Promise<OpResult<KeyCheck>> {
  return audited(
    ctx,
    "database_verify_key",
    subjectOf(input.ref),
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      const key = identityOf(input.identity);
      if ("refusal" in key) return key.refusal;
      try {
        return ok(
          await ctx.agent.send("POST /v2/services/{ref}/verify-key", {
            params: { ref: refKey(input.ref) },
            body: { identity: key.identity, ...(input.backup ? { backup: input.backup } : {}) },
            idempotencyKey: input.idempotencyKey,
            redact: [key.identity],
          }),
        );
      } catch (err) {
        return fromError(err);
      }
    },
    (c) => (c.ok ? "(opens it)" : `(${c.reason ?? "does not open it"})`),
  );
}

export interface CloneInput {
  /** The database that is overwritten. */
  ref: Ref;
  /** The database to copy. */
  from: Ref;
  /** The target's reference, typed out: a clone replaces its data. */
  confirm: string;
  /** Copy this backup of `from` instead of dumping it now; `identity` opens it. */
  backup?: string;
  identity?: string;
  idempotencyKey?: string;
}

/** Replaces the database's data with a copy of another's. */
export async function cloneDatabase(ctx: OpsContext, input: CloneInput): Promise<OpResult<JobRun>> {
  return audited(
    ctx,
    "database_clone",
    `${subjectOf(input.ref)} from ${subjectOf(input.from)}`,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      if (input.from.project === "" || input.from.service === "" || input.from.env === "") return invalid("from", "Name the database to copy: project, service and environment.");
      if (refKey(input.from) === refKey(input.ref)) return invalid("from", "A database cannot be copied over itself.");
      if (input.confirm !== refKey(input.ref)) return invalid("confirm", `Type ${refKey(input.ref)} to confirm: a clone replaces the data.`);
      let identity: string | undefined;
      if (input.backup) {
        const key = identityOf(input.identity ?? "");
        if ("refusal" in key) return key.refusal;
        identity = key.identity;
      }
      try {
        return ok(
          await ctx.agent.send("POST /v2/services/{ref}/clone", {
            params: { ref: refKey(input.ref) },
            body: { from: input.from, confirm: input.confirm, ...(input.backup ? { backup: input.backup, identity } : {}) },
            idempotencyKey: input.idempotencyKey,
            redact: identity ? [identity] : undefined,
          }),
        );
      } catch (err) {
        return fromError(err);
      }
    },
    (run) => `(run ${run.id})`,
  );
}

export interface RotatePasswordInput {
  ref: Ref;
  /** The database's reference, typed out. */
  confirm: string;
  idempotencyKey?: string;
}

/** Changes the password of a managed database; the services that use it read the new one when they are redeployed. */
export async function rotatePassword(ctx: OpsContext, input: RotatePasswordInput): Promise<OpResult<RotatePasswordResult>> {
  return audited(
    ctx,
    "database_rotate_password",
    subjectOf(input.ref),
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      if (input.confirm !== refKey(input.ref)) return invalid("confirm", `Type ${refKey(input.ref)} to confirm.`);
      try {
        return ok(await ctx.agent.send("POST /v2/services/{ref}/rotate-password", { params: { ref: refKey(input.ref) }, body: { confirm: input.confirm }, idempotencyKey: input.idempotencyKey }));
      } catch (err) {
        return fromError(err);
      }
    },
    (r) => `(${r.stale.length} service${r.stale.length === 1 ? "" : "s"} to redeploy)`,
  );
}

export interface RestoreTestStatusInput {
  ref: Ref;
  testId: string;
}

/** One restore test as the agent records it so far: what the dialog that started it polls. A read: it is not audited. */
export async function restoreTestStatus(ctx: OpsContext, input: RestoreTestStatusInput): Promise<OpResult<RestoreTest>> {
  try {
    const page = await ctx.agent.get("GET /v2/services/{ref}/restore-tests", { params: { ref: refKey(input.ref) }, query: { limit: 20 }, fresh: true });
    const test = page.items.find((t) => t.id === input.testId);
    return test ? ok(test) : failure("not_found", "The agent has no record of this test.", 404);
  } catch (err) {
    return fromError(err);
  }
}

/**
 * Reads one page of a table of the database, read-only. It needs the deploy scope: it shows data, which a read token never
 * does. The dashboard's log gets the table, the filter's column and whether hidden columns were revealed, never the filter's
 * value (an address, a name).
 */
export async function exploreRows(ctx: OpsContext, input: { ref: Ref; request: ExploreRowsRequest }): Promise<OpResult<ExploreRows>> {
  const q = input.request;
  const what = `${subjectOf(input.ref)} ${q.schema ? `${q.schema}.` : ""}${q.table}${q.filter ? ` where ${q.filter.column} ${q.filter.op}` : ""}${q.reveal ? ", hidden columns revealed" : ""}`;
  return audited(ctx, "database_read", what, async () => {
    const refused = requireScope(ctx, "deploy");
    if (refused) return refused;
    if (!q.table) return invalid("table", "Say which table to read.");
    try {
      return ok(await ctx.agent.send("POST /v2/services/{ref}/explore/rows", { params: { ref: refKey(input.ref) }, body: q }));
    } catch (err) {
      return fromError(err);
    }
  });
}
