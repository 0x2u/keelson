import type { AgentClient } from "@/lib/agent";
import { AgentError } from "@/lib/agent-core";
import { parseRef } from "@/lib/api-v1-core";

type Agent = Pick<AgentClient, "get" | "send">;

const refused = (): AgentError => new AgentError(403, "your account is not allowed on that project", { error: "your account is not allowed on that project", code: "forbidden" });

/**
 * The agent client of an account held to some projects: no write leaves it but one about those projects. The action has
 * already checked the project it was given; this is the second lock, on what is really sent, so an id that belongs to another
 * project, or an operation that later reaches further than its name, is refused here. Reads pass: they are the operations'
 * own, and what they answer is the operation's to narrow.
 */
export function limitedAgent(agent: Agent, projects: readonly string[]): Agent {
  async function projectOf(key: string, params: Record<string, string>): Promise<string | undefined> {
    if (params.project !== undefined) return params.project;
    if (params.ref !== undefined) return parseRef(params.ref)?.project;
    if (params.id !== undefined && key.includes("/v2/deployments/{id}")) return (await agent.get("GET /v2/deployments/{id}", { params: { id: params.id }, fresh: true })).project;
    return undefined;
  }
  return {
    get: agent.get.bind(agent),
    async send(key, opts) {
      const params = ((opts as { params?: Record<string, string> }).params ?? {}) as Record<string, string>;
      const project = await projectOf(key, params);
      if (project === undefined || !projects.includes(project)) throw refused();
      return agent.send(key, opts);
    },
  };
}
