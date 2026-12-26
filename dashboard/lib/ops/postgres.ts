import type { PostgresStatus } from "@/contract/types";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { fromError, ok, type OpResult } from "@/lib/ops/result";

// The version of the managed PostgreSQL of a server. Every managed database of the server is in it, so each of these needs
// `config`. What is allowed, and when, is the agent's to say: these only ask.

async function change(ctx: OpsContext, event: string, subject: string, send: () => Promise<PostgresStatus>): Promise<OpResult<PostgresStatus>> {
  return audited(ctx, event, subject, async () => {
    const refused = requireScope(ctx, "config");
    if (refused) return refused;
    try {
      return ok(await send());
    } catch (err) {
      return fromError(err);
    }
  });
}

/** Starts an upgrade, or only its trial on a copy. It answers once the upgrade runs; the status says how it goes. */
export function upgradePostgres(ctx: OpsContext, input: { version: number; tryOnly: boolean }): Promise<OpResult<PostgresStatus>> {
  return change(ctx, input.tryOnly ? "postgres_upgrade_trial" : "postgres_upgrade", `PostgreSQL to ${input.version}`, () =>
    ctx.agent.send("POST /v2/server/postgres/upgrade", { body: { version: input.version, ...(input.tryOnly ? { try_only: true } : {}) } }),
  );
}

/** Runs PostgreSQL on the data kept from before its last change of version. */
export function revertPostgres(ctx: OpsContext, input: { version: number }): Promise<OpResult<PostgresStatus>> {
  return change(ctx, "postgres_revert", `PostgreSQL to ${input.version}`, () => ctx.agent.send("POST /v2/server/postgres/revert", { body: { version: input.version } }));
}

/** Deletes those data. */
export function dropPreviousPostgres(ctx: OpsContext): Promise<OpResult<PostgresStatus>> {
  return change(ctx, "postgres_drop_previous", "the data kept from before the upgrade of PostgreSQL", () => ctx.agent.send("DELETE /v2/server/postgres/previous", {}));
}
