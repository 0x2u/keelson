import "server-only";
import type { AgentUpdate } from "@/contract/types";
import { agentFor, type AgentClient } from "@/lib/agent";
import { agentUpdate, offersUpdate } from "@/lib/agent-binaries-core";
import { planFleet, type FleetPlan } from "@/lib/agent-update-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { canRunServices } from "@/lib/machine-core";
import { getCredentials } from "@/lib/servers";

/** How long one look at the updater's status may take: the page does not wait for a server that is slow to answer. */
const READ_TIMEOUT_MS = 4000;

/**
 * What the server says about updating its own agent, or null when one-click is not available there: an agent from before the
 * updater answers 404, the updater is not installed (`available: false`), or the agent does not answer at all.
 */
export async function readAgentUpdate(agent: AgentClient): Promise<AgentUpdate | null> {
  try {
    const update = await agent.get("GET /v2/server/update", { fresh: true, timeoutMs: READ_TIMEOUT_MS });
    return update?.available === true ? update : null;
  } catch {
    return null;
  }
}

/**
 * Which servers of the fleet are behind the agent this dashboard carries, and how each is updated. Only a server that answers,
 * serves traffic and has a deploy secret here is asked whether it has the updater; the others are updated on their own page.
 */
export async function fleetUpdatePlan(fleet: readonly ServerSnapshot[], carried: string | null): Promise<FleetPlan> {
  const behind = fleet.filter((s) => s.reach === "up" && s.info !== undefined && canRunServices(s.server) && offersUpdate(agentUpdate(s.info.version, carried)));
  const entries = await Promise.all(
    behind.map(async (s) => {
      const credentials = s.server.canDeploy ? getCredentials(s.server.id) : null;
      return { id: s.server.id, name: s.server.name, version: s.info?.version ?? "", update: credentials ? await readAgentUpdate(agentFor(credentials)) : null };
    }),
  );
  return planFleet(
    entries.sort((a, b) => a.name.localeCompare(b.name)),
    carried,
  );
}
