import type { Metadata } from "next";
import Link from "next/link";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PageHeader } from "@/components/page-header";
import { ServersList } from "@/components/servers/ServersList";
import { Button } from "@/components/ui/button";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { attentionItems } from "@/lib/attention-core";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { serverRows } from "@/lib/servers-view-core";

export const metadata: Metadata = { title: "Servers" };
export const dynamic = "force-dynamic";

export default async function ServersPage() {
  const fleet = await fleetSnapshots();
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const rows = serverRows(fleet, attentionItems(fleet, now), bundledAgentVersion());

  return (
    <>
      <PageHeader
        title="Servers"
        actions={
          <>
            <LiveRefresh generatedAt={now} />
            <Button asChild>
              <Link href="/servers/new">Add server</Link>
            </Button>
          </>
        }
      />
      <ServersList rows={rows} />
    </>
  );
}
