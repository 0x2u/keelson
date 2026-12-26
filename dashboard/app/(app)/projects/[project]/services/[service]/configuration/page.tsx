import type { Metadata } from "next";
import { HeaderActions } from "@/components/service/header-actions";
import { serviceTabHref } from "@/components/service/nav";
import { Recipe } from "@/components/service/Recipe";
import { SecretsPanel } from "@/components/service/SecretsPanel";
import { servicePage } from "@/components/service/service-page";
import { UsedConnections } from "@/components/service/UsedConnections";
import { PageBody, Section } from "@/components/ui/page";
import { projectTabHref } from "@/lib/nav-core";
import { clientOf, loadCapabilities, loadSecrets, loadServiceDeployments, orFallback } from "@/lib/project-data";
import { serviceConnections } from "@/lib/project-view-core";
import { secretsPanel } from "@/lib/secrets-panel-core";
import { plannedPhases, publishTargets, recipeTriggers, stepTypes } from "@/lib/service-view-core";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

type Params = Promise<{ project: string; service: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { project, service } = await params;
  return { title: `Configuration · ${service} · ${project}` };
}

/** How a service is set up: its variables and secrets, the connections it takes, what starts a deployment and what one goes through. */
export default async function ServiceConfigurationPage({ params, searchParams }: { params: Params; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read", project: (await params).project });
  return servicePage(params, searchParams, "configuration", async (ctx) => {
    const { query, serverId, snapshot, placement, chosen, view, ref, canEdit } = ctx;
    const client = clientOf(serverId);
    const [capabilities, secrets, lastDeployment, deployments] = await Promise.all([
      loadCapabilities(serverId),
      loadSecrets(serverId, ref.project),
      view.last_deployment && client ? orFallback(client.get("GET /v2/deployments/{id}", { params: { id: view.last_deployment.id } }), undefined) : Promise.resolve(undefined),
      loadServiceDeployments(serverId, ref),
    ]);
    const server = Array.isArray(query.server) ? query.server[0] : query.server;
    const panel = secretsPanel({ ref, env: chosen.env, declared: placement.project.secrets, infos: secrets, stale: view.stale });
    return {
      actions: <HeaderActions ctx={ctx} deployments={deployments} />,
      children: (
        <PageBody>
          <Section title="Variables and secrets" description="What the service reads at run time, where each value comes from and which one wins.">
            <SecretsPanel serverId={serverId} project={ref.project} panel={panel} declared={placement.project.secrets} baseHash={placement.project.hash} canEdit={canEdit} redeployHref={`${serviceTabHref(ref, "configuration", server)}&deploy=1`} />
          </Section>
          <Section title="Connections used" description="What it takes from outside its definition, and whether this server holds it.">
            <UsedConnections items={serviceConnections(view, snapshot.connections)} />
          </Section>
          <Section title="Recipe" description="What starts a deployment, and what one goes through.">
            <Recipe
              manual={view.triggers.manual}
              triggers={recipeTriggers(view.triggers, capabilities)}
              phases={plannedPhases(lastDeployment)}
              steps={stepTypes(capabilities)}
              publish={publishTargets(view.kind, capabilities)}
              env={view.env}
              editHref={projectTabHref(ref.project, "config")}
            />
          </Section>
        </PageBody>
      ),
    };
  });
}
