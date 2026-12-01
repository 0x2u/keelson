import type { Ref, SourceRef } from "@/contract/types";
import type { AgentClient } from "@/lib/agent";
import type { OpResult } from "@/lib/ops/result";
import { forbidden } from "@/lib/ops/result";

/** What a credential may do: read everything, also deploy, also change configuration and secrets (the scopes of an API token). */
export type OpScope = "read" | "deploy" | "config";

const RANK: Record<OpScope, number> = { read: 0, deploy: 1, config: 2 };

/** One line of the dashboard's audit log, as an operation writes it. */
export interface OpAuditEntry {
  /** A stable code: `deployment_deploy`, `deployment_deploy_failed`. */
  event: string;
  detail: string;
  /** "dashboard" for the operator signed in, "token:<name>" for an API token. */
  actor: string;
}

/**
 * Everything an operation needs and nothing it reaches for: the agent client of one server, who is asking and with what
 * scope, and where to write the audit line. The caller builds it (a session, a token); the operation never reads a cookie
 * or a database, so the same code serves every door and a test needs no more than a fake agent.
 */
export interface OpsContext {
  agent: Pick<AgentClient, "send" | "get">;
  server: { id: string; name: string };
  actor: string;
  scope: OpScope;
  audit: (entry: OpAuditEntry) => void;
  /**
   * Where the agent downloads the code of a commit from (the archive and a short-lived token), for a deployment that names a
   * commit: the project's repository is not on the server. Absent where nothing can say (a test, a server without a GitHub
   * connection): the agent then builds from the project's source directory or refuses with its own reason.
   */
  sourceFor?: (ref: Ref, sha: string) => Promise<SourceRef | undefined>;
}

/** Refuses an operation the credential's scope does not cover, naming the scope it needs. */
export function requireScope(ctx: Pick<OpsContext, "scope">, needed: OpScope): OpResult<never> | undefined {
  if (RANK[ctx.scope] >= RANK[needed]) return undefined;
  return forbidden(`this credential has the ${ctx.scope} scope; this needs the ${needed} scope`);
}
