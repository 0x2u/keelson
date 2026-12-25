import type { ConfigOutcome, Issue, Ref, SourceRef } from "@/contract/types";
import type { AgentClient } from "@/lib/agent";
import type { Handoff } from "@/lib/handoff-core";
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

/** A commit to build on another server and deploy where the service runs. */
export interface HandoffRequest {
  /** The server that runs the service: the context's own. */
  serving: { id: string; name: string };
  /** The name `build.on` gives: the server that builds. */
  builder: string;
  ref: Ref;
  sha: string;
  branch?: string;
  trigger: string;
  committedAt?: string;
  actor: string;
  /** A repeat of the same request is answered with the handoff it began. */
  idempotencyKey?: string;
}

/** What carries a build from one server to another (lib/handoff.ts). Absent where nothing can: a service that builds elsewhere is then refused. */
export interface HandoffHost {
  /** Checks the builder, starts the build on it and records the handoff, all before answering; or refuses having done nothing. */
  start(request: HandoffRequest): Promise<OpResult<Handoff>>;
  /** Stops a handoff of a service of this server that has not yet been handed to its deployment. */
  cancel(id: string, serving: { id: string; name: string }): Promise<OpResult<Handoff>>;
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
  /** An API token asks, not a person who signed in. */
  token?: true;
  scope: OpScope;
  audit: (entry: OpAuditEntry) => void;
  /**
   * Where the agent downloads the code of a commit from (the archive and a short-lived token), for a deployment that names a
   * commit: the project's repository is not on the server. Absent where nothing can say (a test, a server without a GitHub
   * connection): the agent then builds from the project's source directory or refuses with its own reason.
   */
  sourceFor?: (ref: Ref, sha: string) => Promise<SourceRef | undefined>;
  /** Hands a commit of a service that builds on another server (`build.on`) to the server that builds it. */
  handoff?: HandoffHost;
  /**
   * Writes a write of a project's file that the agent accepted to the copies other servers hold because one builds for the
   * other (`build.on`, lib/builder-copies.ts), and answers a warning for each that could not follow. Absent where nothing
   * can (a test): the other copies are then left as they are.
   */
  followCopies?: (ctx: OpsContext, project: string, baseHash: string | undefined, written: ConfigOutcome, comment: string | undefined) => Promise<Issue[]>;
}

/** Refuses an operation the credential's scope does not cover, naming the scope it needs. */
export function requireScope(ctx: Pick<OpsContext, "scope">, needed: OpScope): OpResult<never> | undefined {
  if (RANK[ctx.scope] >= RANK[needed]) return undefined;
  return forbidden(`this credential has the ${ctx.scope} scope; this needs the ${needed} scope`);
}
