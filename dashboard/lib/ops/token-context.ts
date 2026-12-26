import "server-only";
import { agentFor, type AgentClient } from "@/lib/agent";
import type { ApiToken } from "@/lib/api-tokens-core";
import { audit } from "@/lib/auth/store";
import { followOtherCopies } from "@/lib/builder-copies";
import { handoffHost } from "@/lib/handoff";
import { sourceFor } from "@/lib/ops/source-for";
import type { OpsContext } from "@/lib/ops/context";
import type { ServerCredentials } from "@/lib/servers";

/** The label that stands for a token in the dashboard's audit log. */
export const actorOf = (token: Pick<ApiToken, "name">): string => `token:${token.name}`;

/** The same label for the agent's audit log: printable ASCII only, so it can travel in a header. */
const agentActorOf = (token: Pick<ApiToken, "name">): string => actorOf(token).replace(/[^\x20-\x7e]/g, "?");

/** What a route of the operator API reaches on a server: an operation's context, and the streams that only a read needs. */
export interface RestContext extends OpsContext {
  agent: Pick<AgentClient, "get" | "send" | "stream">;
}

/**
 * The context of an operation made with an API token: the scope the token has (an operation refuses what it does not cover),
 * the agent told who asks (`token:<name>`), and the audit line in the dashboard's log with the caller's address. The counterpart
 * of sessionContext for the operator who is signed in.
 */
export function tokenContext(server: ServerCredentials, token: ApiToken, ip: string): RestContext {
  return {
    agent: agentFor(server, agentActorOf(token)),
    server: { id: server.id, name: server.name },
    actor: actorOf(token),
    token: true,
    scope: token.scope,
    audit: (e) => audit(e.event, e.detail, ip, e.actor),
    sourceFor: sourceFor(server.id),
    handoff: handoffHost(),
    followCopies: followOtherCopies,
  };
}
