import type { Metadata } from "next";
import { PageSection } from "@/components/layout";
import { UsedConnections } from "@/components/projects/ConnectionsTab";
import { RecipeView } from "@/components/projects/RecipeView";
import { SecretsPanel } from "@/components/projects/SecretsPanel";
import { servicePage } from "@/components/projects/service-page";
import { serviceTabHref } from "@/components/projects/ServiceNav";
import { clientOf, loadCapabilities, loadSecrets, orFallback } from "@/lib/project-data";
import { serviceConnections } from "@/lib/project-view-core";
import { secretsPanel } from "@/lib/secrets-panel-core";
import { plannedPhases, publishTargets, recipeTriggers, stepTypes } from "@/lib/service-view-core";

export const dynamic = "force-dynamic";

type Params = Promise<{ project: string; service: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { project, service } = await params;
  return { title: `Configuration · ${service} · ${project}` };
}

/** How a service is set up: its variables and secrets, the connections it takes, what starts a deployment and what one goes through. */
export default function ServiceConfigurationPage({ params, searchParams }: { params: Params; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return servicePage(params, searchParams, "configuration", async ({ query, serverId, snapshot, placement, chosen, view, ref, canDeploy }) => {
    const client = clientOf(serverId);
    const [capabilities, secrets, lastDeployment] = await Promise.all([
      loadCapabilities(serverId),
      loadSecrets(serverId, ref.project),
      view.last_deployment && client ? orFallback(client.get("GET /v2/deployments/{id}", { params: { id: view.last_deployment.id } }), undefined) : Promise.resolve(undefined),
    ]);
    const server = Array.isArray(query.server) ? query.server[0] : query.server;
    const panel = secretsPanel({ ref, env: chosen.env, declared: placement.project.secrets, infos: secrets, stale: view.stale });
    return {
      children: (
        <div className="space-y-10">
          <PageSection title="Variables and secrets">
            <SecretsPanel serverId={serverId} project={ref.project} panel={panel} declared={placement.project.secrets} baseHash={placement.project.hash} canEdit={canDeploy} redeployHref={`${serviceTabHref(ref, "overview", server)}&deploy=1`} />
          </PageSection>
          <PageSection title="Connections used">
            <UsedConnections items={serviceConnections(view, snapshot.connections)} />
          </PageSection>
          <PageSection title="Recipe">
            <RecipeView manual={view.triggers.manual} triggers={recipeTriggers(view.triggers, capabilities)} phases={plannedPhases(lastDeployment)} steps={stepTypes(capabilities)} publish={publishTargets(view.kind, capabilities)} />
          </PageSection>
        </div>
      ),
    };
  });
}
