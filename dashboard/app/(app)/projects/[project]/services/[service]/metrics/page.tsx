import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { LastChanges } from "@/components/kit/beside";
import { HeaderActions } from "@/components/service/header-actions";
import { hasMetrics, serviceTabHref } from "@/components/service/nav";
import { ReplicaPills } from "@/components/service/Replicas";
import { servicePage } from "@/components/service/service-page";
import { ServiceLive } from "@/components/service/ServiceLive";
import { TrafficSkeleton, TrafficView } from "@/components/traffic/TrafficView";
import { PageBody, Section, WithAside } from "@/components/ui/page";
import { refKey } from "@/lib/agent-core";
import { loadServiceDeployments } from "@/lib/project-data";
import { parseReplica } from "@/lib/replicas-core";
import { serverTraffic } from "@/lib/server-data";
import { requireSession } from "@/lib/session";
import { parseTrafficRange } from "@/lib/traffic-core";

export const dynamic = "force-dynamic";

type Params = Promise<{ project: string; service: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { project, service } = await params;
  return { title: `Metrics · ${service} · ${project}` };
}

/** What a service takes and what its visitors get: its container live, then the traffic of its hosts over a range. */
export default async function ServiceMetricsPage({ params, searchParams }: { params: Params; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read", project: (await params).project });
  return servicePage(params, searchParams, "metrics", async (ctx) => {
    const { query, serverId, view, ref } = ctx;
    if (!hasMetrics(view)) notFound();
    const deployments = await loadServiceDeployments(serverId, ref);
    const server = Array.isArray(query.server) ? query.server[0] : query.server;
    const replica = parseReplica(query.replica, view.replicas);
    const range = parseTrafficRange(query.traffic);
    return {
      actions: <HeaderActions ctx={ctx} deployments={deployments} />,
      children: (
        <WithAside aside={<LastChanges snapshots={[ctx.snapshot]} now={ctx.generatedAt} about={(r) => refKey(r) === refKey(ref)} />}>
          <PageBody>
            {view.kind === "container" && (
              <Section title="Now" actions={<ReplicaPills replicas={view.replicas} selected={replica} base={serviceTabHref(ref, "metrics", server)} />}>
                <ServiceLive key={`${view.updated_at} ${replica}`} serverId={serverId} service={refKey(ref)} running={view.state !== "stopped" && view.version !== undefined} replica={replica} show="stats" />
              </Section>
            )}
            {view.hosts.length > 0 && (
              <Suspense key={range} fallback={<TrafficSkeleton />}>
                <TrafficView
                  traffic={serverTraffic(serverId, range, refKey(ref))}
                  range={range}
                  href={(r) => `${serviceTabHref(ref, "metrics", server)}&traffic=${r}`}
                  hosts={view.hosts.length > 1}
                  description={`What the proxy served on ${view.hosts.join(", ")}, from its access log.`}
                />
              </Suspense>
            )}
          </PageBody>
        </WithAside>
      ),
    };
  });
}
