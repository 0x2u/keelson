import type { ErrorCode, Issue } from "@/contract/types";
import { AgentError } from "@/lib/agent-core";

// What an operation answers. Every caller (a server action of the dashboard, a route of the operator API, a tool of the MCP)
// gets the same shape, whatever went wrong, and turns it into its own transport: a toast, an HTTP status, a tool error.

/** The failures an operation names: the agent's own codes, and the two the dashboard adds. */
export type OpErrorCode = ErrorCode | "unreachable";

export interface OpError {
  code: OpErrorCode;
  /** A sentence for a person; never carries a secret. */
  message: string;
  /** The HTTP status a route answers with. */
  status: number;
  /** Where a refused document or request is wrong. */
  issues: Issue[];
  /** The current hash of a document that changed under the caller. */
  hash?: string;
}

export type OpResult<T> = { ok: true; value: T } | { ok: false; error: OpError };

export const ok = <T>(value: T): OpResult<T> => ({ ok: true, value });

export const failure = (code: OpErrorCode, message: string, status: number, extra: Partial<Pick<OpError, "issues" | "hash">> = {}): OpResult<never> => ({
  ok: false,
  error: { code, message, status, issues: extra.issues ?? [], ...(extra.hash === undefined ? {} : { hash: extra.hash }) },
});

/** The request is wrong before any agent was asked: `path` names the field. */
export const invalid = (path: string, message: string): OpResult<never> => failure("invalid", message, 400, { issues: [{ severity: "error", path, message }] });

/** The credential does not allow this. */
export const forbidden = (message: string): OpResult<never> => failure("forbidden", message, 403);

/** What an operation makes of whatever its agent call threw. Anything that is not an AgentError is a bug: it is not hidden. */
export function fromError(err: unknown): OpResult<never> {
  if (!(err instanceof AgentError)) throw err;
  if (err.status === 0) return failure("unreachable", err.message, 502);
  return failure(err.code ?? "internal", err.message, err.status, { issues: err.issues, hash: err.hash });
}
