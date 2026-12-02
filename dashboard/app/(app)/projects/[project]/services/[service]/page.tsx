import type { Metadata } from "next";
import { PageSection } from "@/components/layout";
import { DeploymentRail } from "@/components/projects/DeploymentRail";
import { ServiceControls } from "@/components/projects/ServiceControls";
import { ServiceFacts } from "@/components/projects/ServiceFacts";
import { HandoffNotice } from "@/components/projects/HandoffNotice";
import { ServiceLive } from "@/components/projects/ServiceLive";
import { servicePage } from "@/components/projects/service-page";
import { actionIntent } from "@/lib/action-intent-core";
import { refKey } from "@/lib/agent-core";
import { handoffForPage } from "@/lib/handoff";
import { noticeOf } from "@/lib/handoff-core";
import { loadCapabilities, loadServiceDeployments } from "@/lib/project-data";
import { deploymentRail, healthProbe, recentVersions, serviceActions } from "@/lib/service-view-core";

export const dynamic = "force-dynamic";

type Params = Promise<{ project: string; service: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { project, service } = await params;
  return { title: `${service} · ${project}` };
}

/** A service in one environment: what serves, what was deployed, its logs. How it is set up is the Configuration tab. */
export default function ServicePage({ params, searchParams }: { params: Params; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return servicePage(params, searchParams, "overview", async ({ query, generatedAt, serverId, view, ref, canDeploy, having }) => {
    const [deployments, capabilities] = await Promise.all([loadServiceDeployments(serverId, ref), loadCapabilities(serverId)]);
    const otherEnvs = having.filter((e) => e.server.id === serverId && e.env.name !== view.env);
    const targets = otherEnvs.map((e) => ({ env: e.env.name, version: e.services.find((s) => s.service === ref.service)?.version }));
    const actions = serviceActions(view, { canDeploy, otherEnvironments: targets.map((t) => t.env) });
    const intent = actionIntent(query);
    const rail = deploymentRail(deployments, view.version, generatedAt);
    // A service that builds on another server: where its latest build is, or why it was not deployed (the dashboard's own record).
    const handoff = handoffForPage(serverId, ref, generatedAt);
    const notice = noticeOf(handoff, generatedAt);
    return {
      actions: <ServiceControls key={`${intent.deploy}-${intent.rollback}-${intent.promote}`} serverId={serverId} service={view} actions={actions} recent={recentVersions(deployments)} targets={targets} intent={intent} />,
      children: (
        <div className="space-y-10">
          {handoff && notice && <HandoffNotice serverId={serverId} project={ref.project} handoffId={handoff.id} notice={notice} canDeploy={canDeploy} />}
          <PageSection title="Serving">
            <ServiceFacts service={view} probe={healthProbe(view.health, capabilities)} />
          </PageSection>
          {rail.length > 0 && (
            <PageSection title="Deployments">
              <DeploymentRail items={rail} />
            </PageSection>
          )}
          {view.kind === "container" && (
            <PageSection title="Logs and stats">
              <ServiceLive serverId={serverId} service={refKey(ref)} running={view.state !== "stopped" && view.version !== undefined} />
            </PageSection>
          )}
        </div>
      ),
    };
  });
}
