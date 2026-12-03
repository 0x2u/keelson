import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DeploymentActions } from "@/components/deployments/DeploymentActions";
import { ApprovalBlock, DeploymentFacts, DeploymentSummary } from "@/components/deployments/DeploymentFacts";
import { DeploymentLog } from "@/components/deployments/DeploymentLog";
import { DeploymentSteps } from "@/components/deployments/DeploymentSteps";
import { Version } from "@/components/deployments/Version";
import { LiveRefresh } from "@/components/kit/live";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/code";
import { MetaItem, PageHeader } from "@/components/ui/page";
import { ScopeOwner } from "@/components/shell/scope";
import { CantTell } from "@/components/kit/unanswered";
import { deploymentActions, deploymentFacts, deploymentLayout, pendingExplanation, stepRows } from "@/lib/deployment-view-core";
import { shortRef } from "@/lib/format";
import { serverHref, serviceCrumbs } from "@/lib/nav-core";
import { loadFleet, locateDeployment } from "@/lib/project-data";
import Link from "next/link";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return { title: `Deployment ${(await params).id}` };
}

export default async function DeploymentPage({ params, searchParams }: { params: Params; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const hint = (await searchParams).server;
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const fleet = await loadFleet();
  const found = await locateDeployment(id, fleet.snapshots, Array.isArray(hint) ? hint[0] : hint);
  if (!found) {
    if (fleet.unanswered.length > 0)
      return (
        <Card>
          <CantTell servers={fleet.unanswered} what="This deployment" />
        </Card>
      );
    notFound();
  }
  const { deployment: d, serverId, canDeploy } = found;
  const ref = { project: d.project, service: d.service, env: d.env };

  // Roll back and promote belong to the service: they are offered on the deployment that is its latest.
  const snapshot = fleet.snapshots.find((s) => s.server.id === serverId);
  const project = snapshot?.projects.find((p) => p.name === d.project);
  const service = project?.services.find((s) => s.service === d.service && s.env === d.env);
  const targets = (project?.services ?? []).filter((s) => s.service === d.service && s.env !== d.env).map((s) => ({ env: s.env, version: s.version }));
  const facts = deploymentFacts(d, now);
  const live = d.status === "pending" || d.status === "running";
  const actions = deploymentActions(d, { canDeploy, latest: service?.last_deployment?.id === d.id, previousVersion: service?.previous_version, otherEnvironments: targets.map((t) => t.env) });

  const rows = stepRows(d.steps, now);
  const failed = rows.find((r) => r.view.tone === "danger");
  const layout = deploymentLayout(d);
  const stepCount = `${rows.length} step${rows.length === 1 ? "" : "s"}`;

  return (
    <>
      <ScopeOwner project={d.project} />
      <LiveRefresh servers={[serverId]} slices={["deployments", "services"]} />
      <PageHeader
        crumbs={serviceCrumbs(ref, { label: `Deployment ${d.id}` })}
        title={`${d.service}@${d.env}`}
        status={<StatusBadge view={facts.view} />}
        meta={
          <>
            <Version value={shortRef(d.version)} />
            <MetaItem>
              <Link href={serverHref(serverId)} className="hover:text-fg">
                {found.serverName}
              </Link>
            </MetaItem>
            <MetaItem>{facts.trigger}</MetaItem>
            <span className="inline-flex items-center gap-1 font-mono text-xs text-faint">
              {d.id}
              <CopyButton value={d.id} label="Copy the deployment id" />
            </span>
          </>
        }
        actions={actions.length > 0 && <DeploymentActions serverId={serverId} deploymentId={d.id} service={ref} version={d.version} previousVersion={service?.previous_version} actions={actions} targets={targets} />}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-6">
          {layout === "deciding" ? (
            <ApprovalBlock facts={facts} env={d.env} />
          ) : (
            <DeploymentSummary facts={facts} status={d.status} env={d.env} waiting={pendingExplanation(d)} failedStep={failed?.label} />
          )}
          <Card>
            {layout === "over-good" ? (
              <CardBody className="pt-4">
                <DeploymentSteps rows={rows} summary={rows.length > 0 ? `${stepCount}${facts.took ? `, ${facts.took}` : ""}` : undefined} />
              </CardBody>
            ) : (
              <>
                <CardHeader title="Steps" description={rows.length > 0 ? stepCount : undefined} />
                <CardBody>
                  <DeploymentSteps rows={rows} />
                </CardBody>
              </>
            )}
          </Card>
          <DeploymentLog key={`${d.id}-${d.status}`} serverId={serverId} id={d.id} live={live} failedStep={failed?.name} collapsed={layout === "over-good"} />
        </div>
        <aside className="min-w-0">
          <Card className="lg:sticky lg:top-32">
            <CardHeader title="Facts" />
            <CardBody>
              <DeploymentFacts facts={facts} />
            </CardBody>
          </Card>
        </aside>
      </div>
    </>
  );
}
