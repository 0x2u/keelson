import "server-only";
import { refKey } from "@/lib/agent-core";
import { latestHandoff } from "@/lib/handoff";
import { deploymentHref } from "@/lib/nav-core";
import { pipelineOf, type Pipeline } from "@/lib/pipeline-core";
import { loadPipeline } from "@/lib/pipeline-data";
import type { FleetView } from "@/lib/project-data";
import type { Placement } from "@/lib/projects-core";

/** The latest pipeline of a service and the page that shows it. */
export interface LastPipeline {
  pipeline: Pipeline;
  href: string;
}

/**
 * The latest pipeline of each service of a placement that has one, by `refKey`: its newest deployment, or the handoff that
 * began after it (a build on another server that has no deployment here yet). A service whose records cannot be read has
 * none; the page shows its configuration without a last run.
 */
export async function lastPipelines(fleet: FleetView, placement: Placement, now: number): Promise<Map<string, LastPipeline>> {
  const serverId = placement.server.id;
  const found = await Promise.all(
    placement.project.services
      .filter((s) => s.kind !== "job" && s.kind !== "database" && !s.build_only)
      .map(async (s): Promise<[string, LastPipeline] | undefined> => {
        const d = s.last_deployment;
        const h = latestHandoff(serverId, s);
        const id = h && (!d || h.servingDeploymentId === d.id || h.createdAt > Date.parse(d.created_at)) ? h.id : d?.id;
        if (!id) return undefined;
        const records = await loadPipeline(id, fleet, serverId).catch(() => undefined);
        if (!records || (!records.serving && !records.handoff)) return undefined;
        const pipeline = pipelineOf(records, now);
        return [refKey(s), { pipeline, href: deploymentHref(pipeline.id, serverId) }];
      }),
  );
  return new Map(found.filter((x): x is [string, LastPipeline] => x !== undefined));
}
