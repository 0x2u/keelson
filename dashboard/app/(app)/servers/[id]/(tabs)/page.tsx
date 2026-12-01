import type { Metadata } from "next";
import { DeploymentsSection, ProxySection, ServicesSection, StatusSection } from "@/components/servers/ServerOverview";
import { ServerHealth } from "@/components/servers/ServerHealth";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverSnapshot } from "@/lib/server-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata(server.name, "Server");
}

/**
 * The overview, short: the services placed here (each says why when it is not fine), the resources now, the latest three
 * deployments and the proxy in a line. The system's detail (build queue, history, storage, platform) is its own tab.
 * Everything is read from the fleet cache.
 */
export default async function ServerOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const snapshot = await serverSnapshot(id);
  const machine = !canRunServices(snapshot.server);

  return (
    <div className="space-y-8">
      <StatusSection snapshot={snapshot} />
      {!machine && <ServicesSection snapshot={snapshot} />}
      <ServerHealth snapshot={snapshot} />
      {!machine && <DeploymentsSection snapshot={snapshot} />}
      {!machine && <ProxySection snapshot={snapshot} />}
    </div>
  );
}
