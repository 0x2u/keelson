import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { LogNow } from "@/components/kit/beside";
import { DeploymentList } from "@/components/service/DeploymentList";
import { HandoffNotice } from "@/components/service/HandoffNotice";
import { serviceTabHref } from "@/components/service/nav";
import { ContainerControls } from "@/components/service/ContainerControls";
import { ContainerUsage } from "@/components/service/ContainerUsage";
import { HeaderActions } from "@/components/service/header-actions";
import { servicePage, type ServiceContext } from "@/components/service/service-page";
import { ReplicasCard } from "@/components/service/Replicas";
import { ServingCard } from "@/components/service/ServingCard";
import { DatabaseServerBackupHint, VolumeBackupHint } from "@/components/projects/ServiceEditors";
import { TrafficGlance } from "@/components/traffic/TrafficView";
import { Callout, EmptyState, Skeleton } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import { PageBody, Section, WithAside } from "@/components/ui/page";
import { refKey } from "@/lib/agent-core";
import { commitInfos } from "@/lib/commit-info";
import { commitKey } from "@/lib/github-core";
import { handoffForPage, waitingFor } from "@/lib/handoff";
import { noticeOf } from "@/lib/handoff-core";
import { commitOf } from "@/lib/image-ref-core";
import { activityHref } from "@/lib/nav-core";
import { loadCapabilities, loadServiceDeployments } from "@/lib/project-data";
import { projectDocument } from "@/lib/project-pipeline-data";
import { serverTraffic, serviceStats } from "@/lib/server-data";
import { deploymentRail, healthProbe } from "@/lib/service-view-core";
import { requireSession } from "@/lib/session";
import { githubRepoOf } from "@/lib/source-archive-core";
import { runsDatabaseServer, unbackedVolumes, volumeDatabaseName } from "@/lib/volume-backup-core";
import { volumeBackupSupport } from "@/lib/volume-backup-data";

export const dynamic = "force-dynamic";

type Params = Promise<{ project: string; service: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { project, service } = await params;
  return { title: `${service} · ${project}` };
}

/** The volumes of the container that no backup covers. Nothing when the file cannot be read or the agent is too old to save one. */
async function VolumeHints({ ctx }: { ctx: ServiceContext }) {
  const { serverId, ref, snapshot, canEdit } = ctx;
  if (!canEdit) return null;
  const file = await projectDocument(serverId, ref.project);
  if (!file) return null;
  const volumes = unbackedVolumes(file.doc, ref.service, ref.env);
  if (volumes.length === 0) return null;
  if (runsDatabaseServer(file.doc, ref.service, ref.env)) return volumes.map((volume) => <DatabaseServerBackupHint key={volume} volume={volume} />);
  const support = await volumeBackupSupport(serverId, snapshot.projects);
  if (!support.supported) return null;
  return volumes.map((volume) => (
    <VolumeBackupHint key={volume} serverId={serverId} project={ref.project} baseHash={file.hash} volume={volume} name={volumeDatabaseName(file.doc, volume)} target={support.target} canDeploy={canEdit} />
  ));
}

/**
 * A service in one environment, at a glance: its container (where it answers, what it takes, its log, restart and stop), what
 * its visitors got today, its latest deployments. Metrics, Logs and Configuration have the rest.
 */
export default async function ServicePage({ params, searchParams }: { params: Params; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read", project: (await params).project });
  return servicePage(params, searchParams, "overview", async (ctx) => {
    const { query, generatedAt, serverId, view, ref, canDeploy } = ctx;
    const [deployments, capabilities] = await Promise.all([loadServiceDeployments(serverId, ref), loadCapabilities(serverId)]);
    const repo = githubRepoOf(ctx.snapshot.projects.find((p) => p.name === ref.project)?.source);
    const shas = deployments.map(commitOf).filter((sha) => sha !== undefined);
    const commits = repo ? await commitInfos(shas.map((sha) => ({ repo, sha }))) : {};
    const rail = deploymentRail(deployments, view.version, generatedAt, (d) => (repo ? commits[commitKey(repo, commitOf(d) ?? "")]?.message : undefined));
    // A service that builds on another server: where its latest build is, or why it was not deployed (the dashboard's own record).
    const handoff = handoffForPage(serverId, ref, generatedAt);
    const waits = handoff && handoff.status !== "waiting" ? waitingFor(serverId, ref) : undefined;
    const notice = noticeOf(handoff, generatedAt, waits);
    const server = Array.isArray(query.server) ? query.server[0] : query.server;
    const configHref = serviceTabHref(ref, "configuration", server);
    const body = (
      <PageBody>
        {handoff && notice && <HandoffNotice serverId={serverId} project={ref.project} handoffId={handoff.id} notice={notice} canDeploy={canDeploy} />}
        {view.stale.length > 0 && (
          <Callout tone="warning" title="Needs a redeploy">
            {view.stale.map((s) => s.name).join(", ")} changed since {view.service} last deployed, and it does not see {view.stale.length === 1 ? "it" : "them"} yet.{" "}
            <Link href={configHref}>See where the values come from</Link>
          </Callout>
        )}
        {view.kind === "container" && (
          <Suspense>
            <VolumeHints ctx={ctx} />
          </Suspense>
        )}
        {view.kind === "container" ? (
          <Section
            title="Container"
            actions={
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button asChild size="sm" variant="secondary">
                  <Link href={serviceTabHref(ref, "logs", server)}>
                    <ICONS.logs /> Logs
                  </Link>
                </Button>
                <ContainerControls serverId={serverId} service={view} canDeploy={ctx.canDeploy} size="sm" />
              </div>
            }
          >
            <ServingCard
              service={view}
              probe={healthProbe(view.health, capabilities)}
              serverId={serverId}
              canDeploy={canDeploy}
              usage={
                view.state !== "stopped" &&
                view.version !== undefined && (
                  <Suspense fallback={<Skeleton className="h-4 w-32" />}>
                    <ContainerUsage history={serviceStats(serverId, refKey(ref))} limit empty={<span className="text-muted">No reading yet</span>} />
                  </Suspense>
                )
              }
            />
            {view.replicas && <ReplicasCard replicas={view.replicas} logs={serviceTabHref(ref, "logs", server)} />}
          </Section>
        ) : (
          <ServingCard service={view} probe={healthProbe(view.health, capabilities)} serverId={serverId} canDeploy={canDeploy} />
        )}
        {view.hosts.length > 0 && (
          <Suspense fallback={<Skeleton className="h-28 rounded-xl" />}>
            <TrafficGlance traffic={serverTraffic(serverId, "24h", refKey(ref))} href={serviceTabHref(ref, "metrics", server)} />
          </Suspense>
        )}
        <Section
          title="Deployments"
          actions={
            rail.length > 0 && (
              <Link href={activityHref({ server: serverId, project: ref.project, service: ref.service })} className="text-[13px] font-medium text-accent-text underline-offset-4 hover:underline">
                All activity
              </Link>
            )
          }
        >
          {rail.length > 0 ? (
            <DeploymentList items={rail} />
          ) : (
            <Card>
              <EmptyState icon={<ICONS.deployment />} title="No deployment yet" description={`Nothing was deployed to ${view.env}. Deploy a version from the header, or push to a branch its triggers watch.`} />
            </Card>
          )}
        </Section>
      </PageBody>
    );
    const runs = view.kind === "container" && view.state !== "stopped" && view.version !== undefined;
    return {
      actions: <HeaderActions ctx={ctx} deployments={deployments} />,
      children: runs ? <WithAside aside={<LogNow serverId={serverId} service={view} />}>{body}</WithAside> : body,
    };
  });
}
