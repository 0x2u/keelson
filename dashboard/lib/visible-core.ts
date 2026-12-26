import { maySee, mayRole, type Account } from "@/lib/accounts-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";

type Who = Pick<Account, "role" | "projects">;

/**
 * What an account sees of a server. One held to some projects gets those projects, their deployments and the connections they
 * use, and nothing of the machine, its proxy or its other containers. One that may not deploy sees a server it cannot write
 * to, as every page already knows to show.
 */
export function visibleTo(account: Who, s: ServerSnapshot): ServerSnapshot {
  const server = mayRole(account, "deploy") ? s.server : { ...s.server, canDeploy: false };
  if (account.projects === null) return server === s.server ? s : { ...s, server };
  return {
    server,
    reach: s.reach,
    ...(s.error === undefined ? {} : { error: s.error }),
    projects: s.projects.filter((p) => maySee(account, p.name)),
    deployments: s.deployments.filter((d) => maySee(account, d.project)),
    observed: [],
    connections: s.connections.flatMap((c) => {
      const used_by = c.used_by.filter((r) => r.project !== "" && maySee(account, r.project));
      return used_by.length > 0 ? [{ name: c.name, type: c.type, defined: c.defined, fields: {}, secrets_set: c.secrets_set, missing: c.missing, used_by }] : [];
    }),
    lastEventSeq: s.lastEventSeq,
    lastSeen: s.lastSeen,
  };
}

/** The fleet as an account sees it: a limited one is not told of a server that holds none of its projects. A server that does not answer stays, for the page to say it cannot tell. */
export function visibleFleet(account: Who, snapshots: readonly ServerSnapshot[]): ServerSnapshot[] {
  const seen = snapshots.map((s) => visibleTo(account, s));
  return account.projects === null ? seen : seen.filter((s) => s.projects.length > 0);
}
