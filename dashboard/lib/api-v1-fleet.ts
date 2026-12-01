import "server-only";
import { canSee } from "@/lib/api-tokens-core";
import { intParam, mergeDeployments, type FleetRoute } from "@/lib/api-v1-core";
import { recentAudit } from "@/lib/auth/store";
import { fleetSnapshot, fleetSnapshots } from "@/lib/fleet-cache";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { failure, invalid, ok } from "@/lib/ops/result";
import { groupProjects } from "@/lib/projects-core";

// The routes that say something about every server at once, read from the fleet cache the pages read: a server that does not
// answer is named, not waited for. What a token sees is what its server list allows.

/** A server as the API tells it. `can_deploy` is about this token: a token that only reads deploys nowhere. */
function summary(s: ServerSnapshot, scope: "read" | "deploy" | "config") {
  return {
    id: s.server.id,
    name: s.server.name,
    url: s.server.url,
    transport: s.server.transport,
    reach: s.reach,
    ...(s.error === undefined ? {} : { error: s.error }),
    ...(s.info === undefined ? {} : { version: s.info.version, read_only: s.info.read_only }),
    can_deploy: s.server.canDeploy && scope !== "read",
    last_seen: s.lastSeen === null ? null : new Date(s.lastSeen).toISOString(),
  };
}

const visible = async (token: Parameters<typeof canSee>[0]): Promise<ServerSnapshot[]> => (await fleetSnapshots()).filter((s) => canSee(token, s.server.id));

const down = (snapshots: readonly ServerSnapshot[]) => snapshots.filter((s) => s.reach === "down").map((s) => ({ id: s.server.id, name: s.server.name, ...(s.error === undefined ? {} : { error: s.error }) }));

export const FLEET_ROUTES: readonly FleetRoute[] = [
  {
    on: "fleet",
    method: "GET",
    pattern: "servers",
    scope: "read",
    run: async (token) => ok({ servers: (await visible(token)).map((s) => summary(s, token.scope)) }),
  },
  {
    // What a server's page shows: the server, its health, its projects with their services, its proxy and the containers no file owns.
    on: "fleet",
    method: "GET",
    pattern: "servers/{server}",
    scope: "read",
    run: async (token, call) => {
      const s = await fleetSnapshot(call.params.server);
      if (!s) return failure("not_found", "server not found", 404);
      return ok({ ...summary(s, token.scope), info: s.info, system: s.system, projects: s.projects, proxy: s.proxy, observed: s.observed });
    },
  },
  {
    on: "fleet",
    method: "GET",
    pattern: "projects",
    scope: "read",
    run: async (token) => {
      const snapshots = await visible(token);
      return ok({ projects: groupProjects(snapshots), unreachable: down(snapshots) });
    },
  },
  {
    on: "fleet",
    method: "GET",
    pattern: "deployments",
    scope: "read",
    run: async (token, call) => {
      const limit = intParam(call.query.get("limit"), 50, 1, 200);
      if (limit === null) return invalid("limit", "limit must be between 1 and 200.");
      const snapshots = await visible(token);
      const deployments = mergeDeployments(snapshots, {
        limit,
        project: call.query.get("project") ?? undefined,
        service: call.query.get("service") ?? undefined,
        env: call.query.get("env") ?? undefined,
        status: call.query.get("status") ?? undefined,
      });
      return ok({ deployments, unreachable: down(snapshots) });
    },
  },
  {
    // The dashboard's log is about the whole dashboard (sign-ins, every server): a token limited to some servers does not read it.
    on: "fleet",
    method: "GET",
    pattern: "audit",
    scope: "read",
    unrestricted: true,
    run: async (_token, call) => {
      const limit = intParam(call.query.get("limit"), 50, 1, 200);
      if (limit === null) return invalid("limit", "limit must be between 1 and 200.");
      return ok({ entries: recentAudit(limit).map((e) => ({ id: e.id, at: new Date(e.at).toISOString(), event: e.event, actor: e.actor, detail: e.detail, ip: e.ip })) });
    },
  },
];
