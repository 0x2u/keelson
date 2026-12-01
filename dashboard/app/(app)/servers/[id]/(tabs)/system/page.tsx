import type { Metadata } from "next";
import { Suspense } from "react";
import { DockerDisk } from "@/components/servers/ServerHealth";
import { HostHistory, HostHistorySkeleton } from "@/components/servers/HostHistory";
import { BuildSection, PlatformSection, StorageSection } from "@/components/servers/ServerOverview";
import { Notice } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { parseRange } from "@/lib/history-core";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverDisk, serverHostHistory, serverSnapshot } from "@/lib/server-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata("System", server.name);
}

/**
 * What the machine and its agent do and keep: the build queue, the resources over the last hours, what the agent stores and
 * for how long, the platform and, folded away, what Docker keeps on disk. The first sections come from the fleet cache; the
 * history and the disk are read from the agent and stream in.
 */
export default async function ServerSystemPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ range?: string | string[] }> }) {
  const [{ id }, { range: rawRange }] = await Promise.all([params, searchParams]);
  const snapshot = await serverSnapshot(id);
  if (snapshot.reach !== "up") return <Notice title="The agent does not answer">{snapshot.error ?? "No answer."} The system can be read again once it does.</Notice>;
  const machine = !canRunServices(snapshot.server);
  const range = parseRange(rawRange);

  return (
    <div className="space-y-8">
      <BuildSection snapshot={snapshot} />
      {!machine && (
        <Suspense fallback={<HostHistorySkeleton />}>
          <HostHistory serverId={id} range={range} history={serverHostHistory(id, range)} />
        </Suspense>
      )}
      <StorageSection snapshot={snapshot} />
      <PlatformSection snapshot={snapshot} bundledVersion={bundledAgentVersion()} machine={machine} />
      <Suspense fallback={<Skeleton aria-hidden className="h-10 w-full rounded-lg" />}>
        <DockerDisk disk={serverDisk(id)} />
      </Suspense>
    </div>
  );
}
