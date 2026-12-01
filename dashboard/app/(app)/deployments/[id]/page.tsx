import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CantTell } from "@/components/fleet/Unreachable";
import { DeploymentActions } from "@/components/deployments/DeploymentActions";
import { ApprovalBlock, DeploymentFacts, DeploymentSummary } from "@/components/deployments/DeploymentFacts";
import { DeploymentLog } from "@/components/deployments/DeploymentLog";
import { DeploymentSteps } from "@/components/deployments/DeploymentSteps";
import { PageSection } from "@/components/layout";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status";
import { deploymentActions, deploymentFacts, deploymentLayout, pendingExplanation, stepRows } from "@/lib/deployment-view-core";
import { serviceCrumbs } from "@/lib/nav-core";
import { loadFleet, locateDeployment } from "@/lib/project-data";
import { shortRef } from "@/lib/format";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return { title: `Deployment ${(await params).id}` };
}

export default async function DeploymentPage({ params, searchParams }: { params: Params; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const hint = (await searchParams).server;
  const generatedAt = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const fleet = await loadFleet();
  const found = await locateDeployment(id, fleet.snapshots, Array.isArray(hint) ? hint[0] : hint);
  if (!found) {
    if (fleet.unanswered.length > 0) return <CantTell servers={fleet.unanswered} what="This deployment" />;
    notFound();
  }
  const { deployment: d, serverId, canDeploy } = found;
  const ref = { project: d.project, service: d.service, env: d.env };

  // Roll back and promote belong to the service: they are offered on the deployment that is its latest.
  const snapshot = fleet.snapshots.find((s) => s.server.id === serverId);
  const project = snapshot?.projects.find((p) => p.name === d.project);
  const service = project?.services.find((s) => s.service === d.service && s.env === d.env);
  const targets = (project?.services ?? []).filter((s) => s.service === d.service && s.env !== d.env).map((s) => ({ env: s.env, version: s.version }));
  const facts = deploymentFacts(d, generatedAt);
  const live = d.status === "pending" || d.status === "running";
  const actions = deploymentActions(d, { canDeploy, latest: service?.last_deployment?.id === d.id, previousVersion: service?.previous_version, otherEnvironments: targets.map((t) => t.env) });

  const rows = stepRows(d.steps, generatedAt);
  const failed = rows.find((r) => r.view.tone === "danger");
  const layout = deploymentLayout(d);
  const stepCount = `${rows.length} step${rows.length === 1 ? "" : "s"}`;

  const summary = <DeploymentSummary facts={facts} status={d.status} env={d.env} waiting={layout === "deciding" ? undefined : pendingExplanation(d)} failedStep={failed?.label} />;
  const log = (collapsed: boolean) => <DeploymentLog key={`${d.id}-${d.status}`} serverId={serverId} id={d.id} live={live} failedStep={failed?.name} collapsed={collapsed} />;

  return (
    <>
      <PageHeader
        title={`${d.service}@${d.env}`}
        breadcrumbs={serviceCrumbs(ref, { label: `Deployment ${d.id}` })}
        status={<StatusBadge view={facts.view} />}
        description={
          <>
            <span className="font-mono text-xs">{shortRef(d.version)}</span> on {found.serverName}
          </>
        }
        actions={
          <>
            <LiveRefresh generatedAt={generatedAt} servers={[serverId]} slices={["deployments", "services"]} />
            {actions.length > 0 && <DeploymentActions serverId={serverId} deploymentId={d.id} service={ref} version={d.version} previousVersion={service?.previous_version} actions={actions} targets={targets} />}
          </>
        }
      />
      <div className="space-y-8">
        {layout === "deciding" ? <ApprovalBlock facts={facts} env={d.env} /> : summary}
        {layout === "over-good" ? (
          <DeploymentSteps rows={rows} summary={rows.length > 0 ? `${stepCount}${facts.took ? `, ${facts.took}` : ""}` : undefined} />
        ) : (
          <PageSection title="Steps">
            <DeploymentSteps rows={rows} />
          </PageSection>
        )}
        {layout === "over-good" ? log(true) : (
          <PageSection title="Log">{log(false)}</PageSection>
        )}
        <PageSection title="Facts">
          <DeploymentFacts facts={facts} />
        </PageSection>
      </div>
    </>
  );
}
