import type { RecoveryDrill, ServerBackupRun, ServerRestore } from "@/contract/types";
import { keyInput } from "@/lib/database-restore-core";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { fromError, invalid, ok, type OpResult } from "@/lib/ops/result";

// The backups of a server itself (its file, its projects, its secrets), and putting one back. The age secret key travels in
// the one request that needs it: it is redacted from what the client logs, and never audited, stored or echoed.

/** Makes a backup now. One that failed is an answer (`ok: false`, with why), not a refusal. */
export async function backUpServer(ctx: OpsContext): Promise<OpResult<ServerBackupRun>> {
  return audited(
    ctx,
    "server_backup",
    "the server itself",
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      try {
        return ok(await ctx.agent.send("POST /v2/server/backups", {}));
      } catch (err) {
        return fromError(err);
      }
    },
    (r) => (r.ok ? `(${r.key})` : `(failed: ${r.error})`),
  );
}

/** Reads a backup and says what restoring it changes; with `apply`, does it. */
export async function restoreServer(ctx: OpsContext, input: { backup: string; identity: string; apply: boolean }): Promise<OpResult<ServerRestore>> {
  return audited(
    ctx,
    input.apply ? "server_restore" : "server_restore_preview",
    `the server from ${input.backup}`,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      if (input.backup === "") return invalid("backup", "Choose the backup to restore.");
      const key = keyInput(input.identity);
      if (key.problem !== undefined) return invalid("identity", key.problem);
      try {
        return ok(await ctx.agent.send("POST /v2/server/backups/restore", { body: { backup: input.backup, identity: key.identity, ...(input.apply ? { apply: true } : {}) }, redact: [key.identity] }));
      } catch (err) {
        return fromError(err);
      }
    },
    (r) => `(${r.projects.length} projects, ${r.secrets} secrets)`,
  );
}

/** Starts a recovery drill: what would come back if the machine was lost, tried in throwaway places. */
export async function startRecoveryDrill(ctx: OpsContext, input: { identity: string }): Promise<OpResult<RecoveryDrill>> {
  return audited(ctx, "recovery_drill", "the server itself", async () => {
    const refused = requireScope(ctx, "deploy");
    if (refused) return refused;
    const key = keyInput(input.identity);
    if (key.problem !== undefined) return invalid("identity", key.problem);
    try {
      return ok(await ctx.agent.send("POST /v2/server/recovery-drill", { body: { identity: key.identity }, redact: [key.identity] }));
    } catch (err) {
      return fromError(err);
    }
  });
}
