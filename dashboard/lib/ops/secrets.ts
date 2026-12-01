import type { SecretsResult } from "@/contract/types";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { fromError, invalid, ok, type OpResult } from "@/lib/ops/result";
import { SECRET_NAME, SECRET_VALUE_MAX, scopeKind } from "@/lib/secrets-panel-core";

// Secrets are write-only: a value goes in here and never comes back, and no audit line, error or result carries one. Which
// names a project accepts (the ones it declares, but for a build scope) is the agent's rule; this checks only the shape.

const SCOPE = /^(server|(project|env|service|preview|build):[A-Za-z0-9][A-Za-z0-9_.@/-]{0,200})$/;
const encoder = new TextEncoder();

export interface SetSecretsInput {
  /** "project:shop", "service:shop/web@staging"... see lib/secrets-panel-core. */
  scope: string;
  /** Name to value. */
  set?: Record<string, string>;
  unset?: string[];
  idempotencyKey?: string;
}

function checkScope(scope: string): OpResult<never> | undefined {
  return SCOPE.test(scope) && scopeKind(scope) !== undefined ? undefined : invalid("scope", "That is not a scope: server, project:<name>, env:<project>/@<env>, service:<ref>, preview:<project>/@<template> or build:<ref>.");
}

/** Sets and unsets values in one scope, all or nothing. The services that use a changed name come back as `stale`. */
export async function setSecrets(ctx: OpsContext, input: SetSecretsInput): Promise<OpResult<SecretsResult>> {
  const set = input.set ?? {};
  const unset = input.unset ?? [];
  const names = [...Object.keys(set), ...unset];
  // The audit line names the scope and the names, never a value.
  return audited(
    ctx,
    "secrets_set",
    `${input.scope}: ${names.join(", ") || "nothing"}`,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const bad = checkScope(input.scope);
      if (bad) return bad;
      if (names.length === 0) return invalid("set", "Say what to set or unset.");
      for (const name of names) if (!SECRET_NAME.test(name)) return invalid(`set.${name}`, "A name has letters, digits and underscores, and does not start with a digit.");
      for (const [name, value] of Object.entries(set)) {
        if (value === "") return invalid(`set.${name}`, "A value is not empty: unset a secret to remove it.");
        if (encoder.encode(value).length > SECRET_VALUE_MAX) return invalid(`set.${name}`, "A value is at most 64 KiB.");
      }
      try {
        return ok(await ctx.agent.send("PUT /v2/secrets", { body: { scope: input.scope, ...(Object.keys(set).length > 0 ? { set } : {}), ...(unset.length > 0 ? { unset } : {}) }, redact: Object.values(set), idempotencyKey: input.idempotencyKey }));
      } catch (err) {
        return fromError(err);
      }
    },
    (r) => `(${r.changed.length} set, ${r.removed.length} removed, ${r.stale.length} to redeploy)`,
  );
}

export interface DeleteSecretsInput {
  scope: string;
  idempotencyKey?: string;
}

/** Deletes every secret of a scope. */
export async function deleteSecrets(ctx: OpsContext, input: DeleteSecretsInput): Promise<OpResult<SecretsResult>> {
  return audited(
    ctx,
    "secrets_delete",
    input.scope,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      const bad = checkScope(input.scope);
      if (bad) return bad;
      try {
        return ok(await ctx.agent.send("DELETE /v2/secrets", { query: { scope: input.scope }, idempotencyKey: input.idempotencyKey }));
      } catch (err) {
        return fromError(err);
      }
    },
    (r) => `(${r.removed.length} removed, ${r.stale.length} to redeploy)`,
  );
}
