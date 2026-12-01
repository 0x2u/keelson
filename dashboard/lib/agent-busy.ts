import "server-only";
import { agentFor } from "@/lib/agent";
import { isUnreachable } from "@/lib/agent-core";
import { readProjects } from "@/lib/fleet-cache";
import type { ServerCredentials } from "@/lib/servers";
import { busyWork } from "@/lib/uninstall-core";

/**
 * The deployments and runs under way on the agent, read through the dashboard's own connection. Replacing or removing the
 * agent while one runs interrupts it (a migration cut in half, a backup abandoned). Unreachable: nothing to ask.
 */
export async function currentlyBusy(server: ServerCredentials): Promise<{ reachable: boolean; busy: string[] }> {
  const agent = agentFor(server);
  try {
    const running = await agent.get("GET /v2/deployments", { query: { status: "running", limit: 20 } });
    const projects = await readProjects(agent);
    return { reachable: true, busy: busyWork(running.items, projects.flatMap((p) => p.services)) };
  } catch (err) {
    // An agent that refuses or fails but answers is reachable: only a network failure means unreachable.
    return { reachable: !isUnreachable(err), busy: [] };
  }
}
