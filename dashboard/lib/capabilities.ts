import "server-only";
import type { Capabilities } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { peekSnapshots } from "@/lib/fleet-cache";
import { getCredentials } from "@/lib/servers";

// The registry of capabilities and connection types (GET /v2/capabilities) is the agent's: menus and forms are built from it.
// It changes with the agent's version, not with its state, so one read is kept for a minute for the whole dashboard.

const KEEP_MS = 60_000;
const holder = globalThis as unknown as { keelsonCapabilities?: { at: number; value: Capabilities } };

/**
 * The registry as the first server that answers publishes it (the servers of a fleet run one version in practice; when they do
 * not, the first one decides). Undefined when no server answers: the pages say there is nothing to build a menu from yet.
 */
export async function loadCapabilities(now: number = Date.now()): Promise<Capabilities | undefined> {
  const kept = holder.keelsonCapabilities;
  if (kept && now - kept.at < KEEP_MS) return kept.value;
  for (const snapshot of peekSnapshots()) {
    if (snapshot.reach !== "up") continue;
    const server = getCredentials(snapshot.server.id);
    if (!server || server.unreadable) continue;
    try {
      const value = await agentFor(server).get("GET /v2/capabilities", {});
      holder.keelsonCapabilities = { at: now, value };
      return value;
    } catch {
      // This server failed just now: the next one may answer.
    }
  }
  return kept?.value;
}
