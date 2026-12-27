import type { Op, Ref, ServiceView } from "@/contract/types";
import { isLocalDestination } from "@/lib/database-view-core";
import { isMap, type Raw } from "@/lib/stage-edit-core";
import { backupDefaults } from "@/lib/volume-backup-core";

// The backups that never leave their server, and the edits that also send them to a bucket. Pure.

/** The databases whose backups are all on their server's disk. One that lists no destination uses the agent's own directory. */
export function localBackups(services: readonly ServiceView[]): Ref[] {
  return services.flatMap((svc) => {
    const backups = svc.enabled ? svc.database?.backups : undefined;
    if (!backups || backups.paused || !backups.destinations.every(isLocalDestination)) return [];
    return [{ project: svc.project, service: svc.service, env: svc.env }];
  });
}

/** Whether what holds the services of a file (the file, or one of its environments) names the destinations of a database itself. */
function names(holder: unknown, service: string): boolean {
  const spec = isMap(holder) && isMap(holder.services) ? holder.services[service] : undefined;
  return isMap(spec) && isMap(spec.backups) && Array.isArray(spec.backups.destinations) && spec.backups.destinations.length > 0;
}

/** Where a project's file writes the destinations of a database for one environment; undefined when they are the server's. */
function destinationsPath(doc: unknown, { service, env }: Ref): string[] | undefined {
  const environment = isMap(doc) && isMap(doc.environments) ? doc.environments[env] : undefined;
  if (names(environment, service)) return ["environments", env, "services", service, "backups", "destinations"];
  return names(doc, service) ? ["services", service, "backups", "destinations"] : undefined;
}

export interface OffsitePlan {
  server: Op[];
  projects: { project: string; ops: Op[] }[];
}

/**
 * The edits that add a connection to the destinations of these databases, and to the server's own, for those that name none and
 * those to come. Nothing is taken away: what is kept on the disk stays there, where a restore is quicker. `directory` is the
 * agent's own, which a server that names no destination uses.
 */
export function offsitePlan(server: unknown, projects: ReadonlyMap<string, unknown>, databases: readonly Ref[], connection: string, directory?: string): OffsitePlan {
  const byProject = new Map<string, Map<string, Op>>();
  for (const ref of databases) {
    const path = destinationsPath(projects.get(ref.project), ref);
    if (!path) continue;
    const ops = byProject.get(ref.project) ?? new Map<string, Op>();
    ops.set(path.join("\0"), { op: "insert", path, index: -1, value: { connection } });
    byProject.set(ref.project, ops);
  }
  const defaults = backupDefaults(server).destinations;
  const kept: readonly Raw[] = defaults.length > 0 || !directory ? defaults : [{ local: directory }];
  return {
    server: defaults.some((d) => d.connection) ? [] : [{ op: "set", path: ["platform", "backups", "destinations"], value: [...kept, { connection }] }],
    projects: [...byProject].map(([project, ops]) => ({ project, ops: [...ops.values()] })),
  };
}
