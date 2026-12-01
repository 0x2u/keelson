import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PageHeader } from "@/components/page-header";
import { ServerTabs } from "@/components/servers/ServerTabs";
import { ServerTabsBar } from "@/components/servers/ServerTabsBar";
import { ServerStatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { agentUpdate, offersUpdate } from "@/lib/agent-binaries-core";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { canRunServices } from "@/lib/machine-core";
import { activityHref, serverCrumbs, serverHref, serverTabs } from "@/lib/nav-core";
import { serverSnapshot } from "@/lib/server-data";

async function ServerStatus({ serverId }: { serverId: string }) {
  const snapshot = await serverSnapshot(serverId);
  const machine = !canRunServices(snapshot.server);
  return <ServerStatusBadge reach={snapshot.reach} machine={machine} />;
}

/** What the muted line under the title adds once the agent has answered: its version, what the server may do, and an update. */
async function AgentVersion({ serverId }: { serverId: string }) {
  const snapshot = await serverSnapshot(serverId);
  const machine = !canRunServices(snapshot.server);
  if (!snapshot.info) return machine ? <> · Does not serve traffic</> : null;
  // A machine that connects out is updated on the machine, not over SSH: no link to the update page.
  const state = machine ? "unknown" : agentUpdate(snapshot.info.version, bundledAgentVersion());
  return (
    <>
      {" · "}agent <span className="font-mono text-xs">{snapshot.info.version}</span>
      {machine ? " · Does not serve traffic" : snapshot.info.read_only ? " · Read-only" : null}
      {state === "newer" && " · Newer than this dashboard"}
      {offersUpdate(state) && (
        <>
          {" · "}
          <Link href={`${serverHref(serverId)}/update`} className="rounded-sm font-medium text-foreground underline-offset-4 hover:underline">
            Update available
          </Link>
        </>
      )}
    </>
  );
}

/**
 * The frame of a server's tabs (Overview, Proxy, System, Observed, Settings): who it is, whether it answers, the pages about the
 * server itself, and the tab bar. The header paints at once; what the fleet cache knows fills in as it arrives.
 */
export default async function ServerTabsLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  const snapshot = await serverSnapshot(id);
  const { server } = snapshot;
  const machine = !canRunServices(server);
  const generatedAt = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request

  return (
    <>
      <PageHeader
        breadcrumbs={serverCrumbs(server)}
        title={server.name}
        status={
          <Suspense fallback={<Skeleton className="h-5 w-28" />}>
            <ServerStatus serverId={id} />
          </Suspense>
        }
        description={
          <span>
            <span className="font-mono text-xs">{server.transport === "relay" ? "Connects to Keelson" : server.url}</span>
            <Suspense fallback={null}>
              <AgentVersion serverId={id} />
            </Suspense>
          </span>
        }
        actions={
          <>
            <LiveRefresh generatedAt={generatedAt} servers={[id]} className="mr-1" />
            <Button asChild variant="outline">
              <Link href={`${serverHref(id)}/config`}>
                Configuration
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={activityHref({ server: id })}>
                Activity
              </Link>
            </Button>
          </>
        }
      />
      <Suspense fallback={<ServerTabs serverId={id} tabs={serverTabs(id, machine)} />}>
        <ServerTabsBar serverId={id} machine={machine} />
      </Suspense>
      {children}
    </>
  );
}
