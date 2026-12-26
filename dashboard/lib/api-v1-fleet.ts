import "server-only";
import { seesProject } from "@/lib/api-token-projects";
import { canSee, type ApiToken } from "@/lib/api-tokens-core";
import { intParam, mergeDeployments, type FleetRoute } from "@/lib/api-v1-core";
import { recentAudit } from "@/lib/auth/store";
import { getHandoff, listHandoffs } from "@/lib/handoff";
import { HANDOFF_ID, HANDOFF_STATUSES, toView, type HandoffStatus } from "@/lib/handoff-core";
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

type Reader = Pick<ApiToken, "servers" | "projects">;

/** What a token sees of a server: only its own projects, when it is limited to some. */
const narrowed = (token: Reader, s: ServerSnapshot): ServerSnapshot =>
  token.projects === null ? s : { ...s, projects: s.projects.filter((p) => seesProject(token, p.name)), deployments: s.deployments.filter((d) => seesProject(token, d.project)) };

const visible = async (token: Reader): Promise<ServerSnapshot[]> => (await fleetSnapshots()).filter((s) => canSee(token, s.server.id)).map((s) => narrowed(token, s));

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
      // The machine, its proxy and its other containers are not the projects of a limited token.
      if (token.projects !== null) return ok({ ...summary(s, token.scope), projects: narrowed(token, s).projects });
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
    // The builds handed to another server (build.on), newest first: the dashboard's own record, not an agent's. A token sees those of the servers it may see.
    on: "fleet",
    method: "GET",
    pattern: "handoffs",
    scope: "read",
    run: async (token, call) => {
      const limit = intParam(call.query.get("limit"), 50, 1, 200);
      if (limit === null) return invalid("limit", "limit must be between 1 and 200.");
      const status = call.query.get("status") ?? undefined;
      if (status !== undefined && !HANDOFF_STATUSES.includes(status as HandoffStatus)) return invalid("status", `status is one of ${HANDOFF_STATUSES.join(", ")}.`);
      const server = call.query.get("server") ?? undefined;
      if (server !== undefined && !canSee(token, server)) return ok({ handoffs: [] });
      // A token limited to some servers reads the newest rows of the whole table and keeps its own: the table is small and bounded.
      const rows = listHandoffs(token.servers === null && token.projects === null ? limit : 200, {
        servingServerId: server,
        project: call.query.get("project") ?? undefined,
        service: call.query.get("service") ?? undefined,
        env: call.query.get("env") ?? undefined,
        status: status as HandoffStatus | undefined,
      });
      return ok({ handoffs: rows.filter((r) => canSee(token, r.servingServerId) && seesProject(token, r.project)).slice(0, limit).map(toView) });
    },
  },
  {
    on: "fleet",
    method: "GET",
    pattern: "handoffs/{id}",
    scope: "read",
    run: async (token, call) => {
      const row = HANDOFF_ID.test(call.params.id) ? getHandoff(call.params.id) : undefined;
      if (!row || !canSee(token, row.servingServerId) || !seesProject(token, row.project)) return failure("not_found", "handoff not found", 404);
      return ok(toView(row));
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
