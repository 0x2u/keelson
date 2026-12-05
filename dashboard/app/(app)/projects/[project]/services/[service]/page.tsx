import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { DeploymentList } from "@/components/service/DeploymentList";
import { HandoffNotice } from "@/components/service/HandoffNotice";
import { serviceTabHref } from "@/components/service/nav";
import { HeaderActions } from "@/components/service/header-actions";
import { servicePage } from "@/components/service/service-page";
import { ServiceLive } from "@/components/service/ServiceLive";
import { ServingCard } from "@/components/service/ServingCard";
import { TrafficSkeleton, TrafficView } from "@/components/traffic/TrafficView";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import { PageBody, Section } from "@/components/ui/page";
import { refKey } from "@/lib/agent-core";
import { handoffForPage } from "@/lib/handoff";
import { noticeOf } from "@/lib/handoff-core";
import { activityHref } from "@/lib/nav-core";
import { loadCapabilities, loadServiceDeployments } from "@/lib/project-data";
import { serverTraffic } from "@/lib/server-data";
import { deploymentRail, healthProbe } from "@/lib/service-view-core";
import { parseTrafficRange } from "@/lib/traffic-core";

export const dynamic = "force-dynamic";

type Params = Promise<{ project: string; service: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { project, service } = await params;
  return { title: `${service} · ${project}` };
}

/** A service in one environment: what serves, what was deployed, its live readings and logs. How it is set up is the Configuration tab. */
export default function ServicePage({ params, searchParams }: { params: Params; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return servicePage(params, searchParams, "overview", async (ctx) => {
    const { query, generatedAt, serverId, view, ref, canDeploy } = ctx;
    const [deployments, capabilities] = await Promise.all([loadServiceDeployments(serverId, ref), loadCapabilities(serverId)]);
    const rail = deploymentRail(deployments, view.version, generatedAt);
    // A service that builds on another server: where its latest build is, or why it was not deployed (the dashboard's own record).
    const handoff = handoffForPage(serverId, ref, generatedAt);
    const notice = noticeOf(handoff, generatedAt);
    const server = Array.isArray(query.server) ? query.server[0] : query.server;
    const configHref = serviceTabHref(ref, "configuration", server);
    const trafficRange = parseTrafficRange(query.traffic);
    return {
      actions: <HeaderActions ctx={ctx} deployments={deployments} />,
      children: (
        <PageBody>
          {handoff && notice && <HandoffNotice serverId={serverId} project={ref.project} handoffId={handoff.id} notice={notice} canDeploy={canDeploy} />}
          {view.stale.length > 0 && (
            <Callout tone="warning" title="Needs a redeploy">
              {view.stale.map((s) => s.name).join(", ")} changed since {view.service} last deployed, and it does not see {view.stale.length === 1 ? "it" : "them"} yet.{" "}
              <Link href={configHref}>See where the values come from</Link>
            </Callout>
          )}
          <Section title="Serving" description={`What answers in ${view.env} now.`}>
            <ServingCard service={view} probe={healthProbe(view.health, capabilities)} serverId={serverId} />
          </Section>
          <Section
            title="Deployments"
            description="The latest first; each opens its steps and log."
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
          {view.hosts.length > 0 && (
            <Suspense key={trafficRange} fallback={<TrafficSkeleton />}>
              <TrafficView
                traffic={serverTraffic(serverId, trafficRange, refKey(ref))}
                range={trafficRange}
                href={(r) => `${serviceTabHref(ref, "overview", server)}&traffic=${r}`}
                hosts={view.hosts.length > 1}
                description={`What the proxy served on ${view.hosts.join(", ")}, from its access log.`}
              />
            </Suspense>
          )}
          {view.kind === "container" && (
            <Section title="Live" description="CPU, memory and network over the last minute, and the container's log as it is written.">
              <ServiceLive serverId={serverId} service={refKey(ref)} running={view.state !== "stopped" && view.version !== undefined} />
            </Section>
          )}
        </PageBody>
      ),
    };
  });
}
