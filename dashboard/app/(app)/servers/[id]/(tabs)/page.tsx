import type { Metadata } from "next";
import { Suspense } from "react";
import { AlarmsNow, LastChanges } from "@/components/kit/beside";
import { ResourcesSection, ResourcesWithHistory } from "@/components/servers/ServerHealth";
import { ProxySection, ServicesSection, StatusSection } from "@/components/servers/ServerOverview";
import { PageBody, WithAside } from "@/components/ui/page";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverHostHistory, serverSnapshot } from "@/lib/server-data";
import { requireSession } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await requireSession({ role: "read" });
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata(server.name, "Server");
}

/**
 * The overview, short: the verdict when the agent does not answer, the resources now (their last day streams in from the
 * agent), the services placed here (each says why when it is not fine), and the proxy when something about it is wrong.
 */
export default async function ServerOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession({ role: "read" });
  const { id } = await params;
  const snapshot = await serverSnapshot(id);
  const machine = !canRunServices(snapshot.server);
  const up = snapshot.reach === "up";
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request

  const body = (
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
      {!machine && <ProxySection snapshot={snapshot} />}
    </PageBody>
  );
  if (machine) return body;
  return (
    <WithAside
      aside={
        <>
          <AlarmsNow snapshot={snapshot} now={now} />
          <LastChanges snapshots={[snapshot]} now={now} />
        </>
      }
    >
      {body}
    </WithAside>
  );
}
