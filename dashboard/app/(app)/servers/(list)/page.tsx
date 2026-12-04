import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { LiveRefresh } from "@/components/kit/live";
import { ServersList } from "@/components/servers/ServersList";
import { Button } from "@/components/ui/button";
import { MetaItem, PageHeader } from "@/components/ui/page";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { attentionItems } from "@/lib/attention-core";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { serverRows } from "@/lib/servers-view-core";

export const metadata: Metadata = { title: "Servers" };
export const dynamic = "force-dynamic";

/** Every server of the fleet, the ones that need a look first. Read from the fleet cache only. */
export default async function ServersPage() {
  const fleet = await fleetSnapshots();
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const rows = serverRows(fleet, attentionItems(fleet, now), bundledAgentVersion());
  const unreachable = rows.filter((r) => r.reach === "down" && !r.machine).length;
  const attention = rows.filter((r) => r.reach === "up" && r.verdict.count > 0).length;
  const online = rows.filter((r) => r.reach === "up" && r.verdict.count === 0).length;

  return (
    <>
      <LiveRefresh slices={["status", "info", "system", "projects", "services", "deployments"]} />
      <PageHeader
        title="Servers"
        description="The machines your projects run and build on, and how each one is doing."
        meta={
          rows.length > 0 ? (
            <>
              <MetaItem>
                <span className="tabular">{rows.length}</span> {rows.length === 1 ? "server" : "servers"}
              </MetaItem>
              {online > 0 && (
                <MetaItem>
                  <span className="tabular">{online}</span> online
                </MetaItem>
              )}
              {attention > 0 && (
                <MetaItem>
                  <span className="tabular">{attention}</span> {attention === 1 ? "needs" : "need"} a look
                </MetaItem>
              )}
              {unreachable > 0 && (
                <MetaItem>
                  <span className="tabular">{unreachable}</span> unreachable
                </MetaItem>
              )}
            </>
          ) : undefined
        }
        actions={
          <Button variant="primary" asChild>
            <Link href="/servers/new">
              <PlusIcon /> Add server
            </Link>
          </Button>
        }
      />
      <ServersList rows={rows} />
    </>
  );
}
