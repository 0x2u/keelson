import "server-only";
import { agentFor } from "@/lib/agent";
import { audit } from "@/lib/auth/store";
import { followOtherCopies } from "@/lib/builder-copies";
import { handoffHost } from "@/lib/handoff";
import { sourceFor } from "@/lib/ops/source-for";
import type { OpsContext } from "@/lib/ops/context";
import { getCredentials } from "@/lib/servers";
import { clientInfo } from "@/lib/session";

/**
 * The context of an operation made by the operator who is signed in: every scope (what the session may do is decided by the
 * step-up of the action that calls, not here), the audit line in the dashboard's log with the client's address, no actor
 * (the dashboard's own log says "the operator" for none). Undefined for a server that is not registered.
 */
export async function sessionContext(serverId: string): Promise<OpsContext | undefined> {
  const server = getCredentials(serverId);
  if (!server) return undefined;
  const { ip } = await clientInfo();
  return {
    agent: agentFor(server, "dashboard"),
    server: { id: server.id, name: server.name },
    actor: "dashboard",
    scope: "config",
    audit: (e) => audit(e.event, e.detail, ip, e.actor === "dashboard" ? undefined : e.actor),
    sourceFor: sourceFor(serverId),
    handoff: handoffHost(),
    followCopies: followOtherCopies,
  };
}
