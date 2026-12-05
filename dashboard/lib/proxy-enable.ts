import "server-only";
import type { AgentClient } from "@/lib/agent";
import { AgentError } from "@/lib/agent-core";
import type { ProxyRead } from "@/lib/proxy-enable-core";

/**
 * What the agent says about a server's proxy, read fresh: it changes when the operator enables it, and the page must not show the
 * state before. A 404 is an agent from before the endpoint; any other failure is null (the page says it cannot tell).
 */
export async function readProxyStatus(agent: Pick<AgentClient, "get">): Promise<ProxyRead> {
  try {
    return await agent.get("GET /v2/server/proxy/status", { fresh: true });
  } catch (err) {
    return err instanceof AgentError && err.status === 404 ? "unsupported" : null;
  }
}
