import { CloudOffIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { HostHistory, HostHistorySkeleton } from "@/components/servers/HostHistory";
import { DockerDisk } from "@/components/servers/ServerHealth";
import { HostChecks } from "@/components/servers/HostChecks";
import { ServerRestartSection } from "@/components/servers/ServerRestartSection";
import { BuildSection, PlatformSection, StorageSection } from "@/components/servers/ServerSystem";
import { Callout, Skeleton } from "@/components/ui/feedback";
import { PageBody, WithAside } from "@/components/ui/page";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { parseRange } from "@/lib/history-core";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverDisk, serverHostHistory, serverSnapshot } from "@/lib/server-data";
import { requireSession } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await requireSession({ role: "read" });
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata("System", server.name);
}

/**
 * What the machine and its agent do and keep: the build queue, the resources over a range, what the agent stores and for how
 * long, the platform and, folded away, what Docker keeps on disk. The first sections come from the fleet cache; the history
 * and the disk are read from the agent and stream in.
 */
export default async function ServerSystemPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ range?: string | string[] }> }) {
  await requireSession({ role: "read" });
  const [{ id }, { range: rawRange }] = await Promise.all([params, searchParams]);
  const snapshot = await serverSnapshot(id);
  if (snapshot.reach !== "up") {
    return (
      <Callout tone="warning" icon={<CloudOffIcon />} title="The agent does not answer">
        {snapshot.error ?? "No answer."} The system can be read again once it does.
      </Callout>
    );
  }
  const machine = !canRunServices(snapshot.server);
  const range = parseRange(rawRange);

  const kept = (
    <>
      <StorageSection snapshot={snapshot} />
      <PlatformSection snapshot={snapshot} bundledVersion={bundledAgentVersion()} machine={machine} />
      <Suspense fallback={<Skeleton aria-hidden className="h-12 w-full rounded-xl" />}>
        <DockerDisk serverId={id} canDeploy={snapshot.server.canDeploy} disk={serverDisk(id)} />
      </Suspense>
    </>
  );
  if (machine)
    return (
      <PageBody>
        <BuildSection snapshot={snapshot} />
        {kept}
      </PageBody>
    );
  // On a wide screen, what the machine does over time is beside what is wrong with it: one explains the other.
  return (
    <WithAside
      stack
      aside={
        <>
          <Suspense key={range} fallback={<HostHistorySkeleton />}>
            <HostHistory serverId={id} range={range} history={serverHostHistory(id, range)} />
          </Suspense>
          {kept}
        </>
      }
    >
      <PageBody>
        <Suspense fallback={<Skeleton aria-hidden className="h-20 w-full rounded-xl" />}>
          <ServerRestartSection server={snapshot.server} health={snapshot.health} />
        </Suspense>
        <HostChecks health={snapshot.health} />
        <BuildSection snapshot={snapshot} />
      </PageBody>
    </WithAside>
  );
}
