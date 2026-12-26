import "server-only";
import { parseAllDocuments } from "yaml";
import { refKey } from "@/lib/agent-core";
import { latestHandoff } from "@/lib/handoff";
import { isBuiltJob } from "@/lib/job-view-core";
import { deploymentHref } from "@/lib/nav-core";
import { pipelineOf, type Pipeline } from "@/lib/pipeline-core";
import { loadPipeline } from "@/lib/pipeline-data";
import { clientOf, orFallback, type FleetView } from "@/lib/project-data";
import type { Placement } from "@/lib/projects-core";
import { isMap } from "@/lib/stage-edit-core";

/** A project's file as the forms of its page edit it: its hash (a save names it) and the project's document as plain data. */
export interface ProjectDocument {
  hash: string;
  doc: unknown;
}

/**
 * The project's document of its file, read so that the forms start from what is written (not from the defaults). Undefined
 * when the file cannot be read or parsed: the page then shows the pipelines without the forms.
 */
export async function projectDocument(serverId: string, project: string): Promise<ProjectDocument | undefined> {
  const file = await orFallback(clientOf(serverId)?.get("GET /v2/projects/{project}/config", { params: { project }, fresh: true }) ?? Promise.resolve(undefined), undefined);
  if (!file) return undefined;
  // A file may hold several documents; the agent edits the one of this project.
  const docs = parseAllDocuments(file.content);
  if (!Array.isArray(docs)) return undefined;
  const mine = docs.map((d) => (d.errors.length === 0 ? d.toJS({ maxAliasCount: 100 }) : undefined)).find((d) => isMap(d) && d.project === project);
  return mine ? { hash: file.hash, doc: mine } : undefined;
}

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
      .filter((s) => (s.kind !== "job" || isBuiltJob(s)) && s.kind !== "database" && !s.build_only)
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
