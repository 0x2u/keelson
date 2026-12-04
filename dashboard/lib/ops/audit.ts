import type { OpAuditEntry, OpsContext } from "@/lib/ops/context";
import type { OpResult } from "@/lib/ops/result";

/**
 * Runs an operation and writes its audit line: `<event>` when it worked, `<event>_failed` with the reason when it did not,
 * both with the server and the subject. An operation that was refused before it began (the scope, the input) is a failure
 * like any other and is written too: somebody tried. Returns the result untouched. `eventOf` names the line of an operation
 * that worked differently from the usual (a deploy that was handed to a builder): the agent's own audit log does not say it.
 */
export async function audited<T>(
  ctx: OpsContext,
  event: string,
  subject: string,
  run: () => Promise<OpResult<T>>,
  detailOf?: (value: T) => string,
  eventOf?: (value: T) => string | undefined,
): Promise<OpResult<T>> {
  const result = await run();
  const base = `${ctx.server.name}: ${subject}`;
  const entry: OpAuditEntry = result.ok
    ? { event: eventOf?.(result.value) ?? event, detail: detailOf ? `${base} ${detailOf(result.value)}` : base, actor: ctx.actor }
    : { event: `${event}_failed`, detail: `${base} (${result.error.code}: ${result.error.message})`, actor: ctx.actor };
  ctx.audit(entry);
  return result;
}
