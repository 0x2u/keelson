import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { componentKey, type StatusComponent } from "@/lib/status-page-core";

/** A service that can be put on a status page, with the public name it starts from. */
export interface Choice extends StatusComponent {
  key: string;
  /** Where it runs, for the operator. */
  where: string;
}

/** The containers whose availability the agents record, outside the environments of pull requests. */
export function publishable(snapshots: readonly ServerSnapshot[]): Choice[] {
  return snapshots
    .flatMap((s) =>
      s.projects.flatMap((p) => {
        const passing = new Set(p.environments.filter((e) => e.template !== undefined).map((e) => e.name));
        return p.services
          .filter((v) => v.kind === "container" && !v.build_only && !passing.has(v.env) && (!v.server || v.server === s.info?.name))
          .map((v) => {
            const c = { server: s.server.id, project: v.project, service: v.service, env: v.env, label: v.service };
            return { ...c, key: componentKey(c), where: `${v.project}/${v.service} · ${v.env} · ${s.server.name}` };
          });
      }),
    )
    .sort((a, b) => a.where.localeCompare(b.where));
}
