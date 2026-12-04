import "server-only";
import type { Deployment } from "@/contract/types";
import type { Located, PushInfo } from "@/lib/pipeline-core";
import { getHandoff, handoffEvents, handoffOfDeployment } from "@/lib/handoff";
import { HANDOFF_ID, type HandoffEvent, type HandoffRow } from "@/lib/handoff-core";
import { clientOf, locateDeployment, orFallback, type FleetView } from "@/lib/project-data";
import { recentDeliveries } from "@/lib/webhook-deliveries";

// The reads of a pipeline's page: the deployment it is reached by, the handoff it belongs to when the image was built on
// another server, the deployment on the other side of that handoff, and the push that started it.

export interface PipelineRecords {
  serving?: Located;
  builder?: Located;
  handoff?: HandoffRow;
  handoffLog?: HandoffEvent[];
  push?: PushInfo;
  /** Whether the server that runs the service takes writes from this dashboard. */
  canDeploy: boolean;
}

async function deploymentOn(fleet: FleetView, serverId: string, id: string): Promise<Located | undefined> {
  const snapshot = fleet.snapshots.find((s) => s.server.id === serverId);
  const client = clientOf(serverId);
  if (!snapshot || !client) return undefined;
  // A builder that does not answer leaves the build job without its steps: the rest of the pipeline is still shown.
  const deployment = await orFallback<Deployment | undefined>(client.get("GET /v2/deployments/{id}", { params: { id }, fresh: true }), undefined);
  return deployment ? { serverId, serverName: snapshot.server.name, deployment } : undefined;
}

/** The records of the pipeline reached by `id`: a deployment's id (on any server) or a handoff's. */
export async function loadPipeline(id: string, fleet: FleetView, hint?: string): Promise<PipelineRecords | undefined> {
  let handoff: HandoffRow | undefined;
  let serving: Located | undefined;
  let builder: Located | undefined;

  if (HANDOFF_ID.test(id)) {
    handoff = getHandoff(id);
    if (!handoff) return undefined;
  } else {
    const found = await locateDeployment(id, fleet.snapshots, hint);
    if (!found) return undefined;
    handoff = handoffOfDeployment(id);
    const located: Located = { serverId: found.serverId, serverName: found.serverName, deployment: found.deployment };
    if (handoff?.builderDeploymentId === id) builder = located;
    else serving = located;
  }

  if (handoff) {
    if (!builder && handoff.builderDeploymentId) builder = await deploymentOn(fleet, handoff.builderServerId, handoff.builderDeploymentId);
    if (!serving && handoff.servingDeploymentId) serving = await deploymentOn(fleet, handoff.servingServerId, handoff.servingDeploymentId);
  }

  const servingServerId = serving?.serverId ?? handoff?.servingServerId;
  const ref = serving?.deployment ?? handoff;
  const sha = serving?.deployment.commit_sha ?? handoff?.sha;
  let push: PushInfo | undefined;
  if (servingServerId && ref && sha) {
    const row = recentDeliveries(servingServerId, { project: ref.project, service: ref.service, env: ref.env }, 50).find((r) => r.sha === sha && r.outcome === "deployed");
    if (row) push = { repo: row.repo, branch: row.branch, sha: row.sha, at: row.at };
  }

  const snapshot = servingServerId ? fleet.snapshots.find((s) => s.server.id === servingServerId) : undefined;
  return { serving, builder, handoff, ...(handoff ? { handoffLog: handoffEvents(handoff.id) } : {}), push, canDeploy: snapshot?.server.canDeploy ?? false };
}
