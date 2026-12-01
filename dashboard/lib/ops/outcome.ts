import type { Issue } from "@/contract/types";
import type { OpErrorCode, OpResult } from "@/lib/ops/result";

// What a server action hands to the browser: plain data, the same shape whatever the operation. An operation's refusal keeps
// its code, its issues and the hash a changed file now has, so a form can show the lines and offer the next step.

export interface ActionFailure {
  ok: false;
  /** A sentence for a person; never carries a secret. */
  error: string;
  code: OpErrorCode;
  issues: Issue[];
  hash?: string;
}

export type ActionOutcome<T> = { ok: true; value: T } | ActionFailure;

export function outcome<T>(result: OpResult<T>): ActionOutcome<T> {
  if (result.ok) return { ok: true, value: result.value };
  const { code, message, issues, hash } = result.error;
  return { ok: false, error: message, code, issues, ...(hash === undefined ? {} : { hash }) };
}

/** A failure that no operation made: the action itself refused (an unknown server, the unlock not given). */
export const refusal = (error: string, code: OpErrorCode = "forbidden"): ActionFailure => ({ ok: false, error, code, issues: [] });
