import type { Metadata } from "next";
import { Suspense } from "react";
import { ResourcesSection, ResourcesWithHistory } from "@/components/servers/ServerHealth";
import { DeploymentsSection, ProxySection, ServicesSection, StatusSection } from "@/components/servers/ServerOverview";
import { PageBody } from "@/components/ui/page";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverHostHistory, serverSnapshot } from "@/lib/server-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata(server.name, "Server");
}

/**
 * The overview, short: the verdict when the agent does not answer, the resources now (their last day streams in from the
 * agent), the services placed here (each says why when it is not fine), the latest three deployments and the proxy in a line.
 */
export default async function ServerOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const snapshot = await serverSnapshot(id);
  const machine = !canRunServices(snapshot.server);
  const up = snapshot.reach === "up";

  return (
    <PageBody>
      <StatusSection snapshot={snapshot} />
      {up && snapshot.system && !machine ? (
        <Suspense fallback={<ResourcesSection snapshot={snapshot} />}>
          <ResourcesWithHistory snapshot={snapshot} history={serverHostHistory(id, "24h")} />
        </Suspense>
      ) : (
        <ResourcesSection snapshot={snapshot} />
      )}
      {!machine && <ServicesSection snapshot={snapshot} />}
      {!machine && <DeploymentsSection snapshot={snapshot} />}
      {!machine && <ProxySection snapshot={snapshot} />}
    </PageBody>
  );
}
