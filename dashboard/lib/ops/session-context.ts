import "server-only";
import { ROLE_SCOPE, actorOfAccount } from "@/lib/accounts-core";
import { agentFor } from "@/lib/agent";
import { audit } from "@/lib/auth/store";
import { followOtherCopies } from "@/lib/builder-copies";
import { handoffHost } from "@/lib/handoff";
import { limitedAgent } from "@/lib/ops/limited-agent";
import { sourceFor } from "@/lib/ops/source-for";
import type { OpsContext } from "@/lib/ops/context";
import { getCredentials } from "@/lib/servers";
import { clientInfo, currentAccount } from "@/lib/session";

/**
 * The context of an operation made by whoever is signed in: the scope of the account's role, the agent told who asks, an
 * agent client that writes only to the account's projects when it is held to some, and the audit line in the dashboard's log
 * with the client's address. The owner is "dashboard" to the agents and no actor in the dashboard's own log, as before there
 * were accounts. Undefined for a server that is not registered, or when nobody is signed in.
 */
export async function sessionContext(serverId: string): Promise<OpsContext | undefined> {
  const [server, account] = [getCredentials(serverId), await currentAccount()];
  if (!server || !account) return undefined;
  const actor = actorOfAccount(account) ?? "dashboard";
  const agent = agentFor(server, actor);
  const { ip } = await clientInfo();
  return {
    agent: account.projects === null ? agent : limitedAgent(agent, account.projects),
    server: { id: server.id, name: server.name },
    actor,
    scope: ROLE_SCOPE[account.role],
    audit: (e) => audit(e.event, e.detail, ip, e.actor === "dashboard" ? undefined : e.actor),
    sourceFor: sourceFor(serverId),
    handoff: handoffHost(),
    followCopies: followOtherCopies,
  };
}
