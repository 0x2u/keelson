import "server-only";
import { agentFor } from "@/lib/agent";
import { KEPT_LINES, LogHub } from "@/lib/log-hub-core";
import { getCredentials } from "@/lib/servers";

const holder = globalThis as unknown as { keelsonLogHub?: LogHub };

/** The one hub of this process. */
export function logHub(): LogHub {
  return (holder.keelsonLogHub ??= new LogHub((serverId, ref, signal, show) => {
    const server = getCredentials(serverId);
    if (!server) throw new Error("the server is not registered any more");
    return agentFor(server).events("GET /v2/services/{ref}/logs", { params: { ref }, query: { tail: KEPT_LINES, ...(show === "output" ? {} : { show }) }, signal });
  }));
}
