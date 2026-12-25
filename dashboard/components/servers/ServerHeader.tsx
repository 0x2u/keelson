import { ArrowUpCircleIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Allowed } from "@/components/kit/access";
import { LiveRefresh } from "@/components/kit/live";
import { ServerStatusBadge } from "@/components/kit/status";
import { AppTile } from "@/components/ui/app-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ICONS } from "@/components/ui/icons";
import { MetaItem, PageHeader } from "@/components/ui/page";
import { agentUpdate, offersUpdate } from "@/lib/agent-binaries-core";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { attention } from "@/lib/attention";
import { summarize } from "@/lib/attention-core";
import { canRunServices } from "@/lib/machine-core";
import { activityHref, serverHref } from "@/lib/nav-core";
import { serverSnapshot } from "@/lib/server-data";

/**
 * The head every page of a server's scope shows: what kind of machine it is, its name, the one status it wears everywhere,
 * how the dashboard reaches it and which agent it runs (with an update when this dashboard carries a newer one). Keeps the
 * page current with the server's changes.
 */
export async function ServerHeader({ serverId, actions }: { serverId: string; actions?: ReactNode }) {
  const snapshot = await serverSnapshot(serverId);
  const { server, info } = snapshot;
  const machine = !canRunServices(server);
  const relay = server.transport === "relay";
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const verdict = snapshot.reach === "up" ? summarize(attention([snapshot], now).items) : undefined;
  // A machine that connects out is updated on the machine itself: no link to the update page.
  const update = info && !machine ? agentUpdate(info.version, bundledAgentVersion()) : "unknown";

  return (
    <>
      <LiveRefresh servers={[serverId]} />
      <PageHeader
        icon={<AppTile name={server.name} icon={machine ? <ICONS.build /> : <ICONS.server />} size="lg" />}
        title={server.name}
        status={<ServerStatusBadge reach={snapshot.reach} machine={machine} attention={verdict} />}
        meta={
          <>
            {relay ? (
              <MetaItem>Connects to Keelson</MetaItem>
            ) : (
              <MetaItem>
                <span className="font-mono text-xs">{server.url}</span>
              </MetaItem>
            )}
            {info && (
              <MetaItem>
                agent <span className="font-mono text-xs">{info.version}</span>
              </MetaItem>
            )}
            {machine && <MetaItem>Does not serve traffic</MetaItem>}
            {!machine && info?.read_only && <MetaItem>Read-only</MetaItem>}
            {update === "newer" && <Badge tone="warning">Newer than this dashboard</Badge>}
            {offersUpdate(update) && (
              <Allowed role="admin">
                <Link href={`${serverHref(serverId)}/update`} className="inline-flex items-center gap-1 rounded-sm font-medium text-accent-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent">
                  <ArrowUpCircleIcon className="size-3.5 text-accent-text!" aria-hidden />
                  Update available
                </Link>
              </Allowed>
            )}
          </>
        }
        actions={
          <>
            {actions}
            <Button variant="ghost" asChild>
              <Link href={activityHref({ server: serverId })}>
                <ICONS.activity /> Activity
              </Link>
            </Button>
          </>
        }
      />
    </>
  );
}
