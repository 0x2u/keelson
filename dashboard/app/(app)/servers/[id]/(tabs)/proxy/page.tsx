import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CantTell } from "@/components/kit/unanswered";
import { ProxyOverview } from "@/components/servers/ProxyOverview";
import { Card } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { loadCapabilities } from "@/lib/capabilities";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverHref } from "@/lib/nav-core";
import { serverSnapshot } from "@/lib/server-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata("Proxy", server.name);
}

/** The reverse proxy: routes, hosts and whether what runs is what the agent generates. Reads the snapshot and the capabilities registry. */
export default async function ProxyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const snapshot = await serverSnapshot(id);
  if (!canRunServices(snapshot.server)) redirect(serverHref(id));
  if (!snapshot.proxy) {
    return snapshot.reach === "up" ? (
      <Callout tone="muted" role="status" title="The proxy has not answered">
        The agent answers but did not give its proxy yet. Reload in a moment.
      </Callout>
    ) : (
      <Card>
        <CantTell servers={[{ id, name: snapshot.server.name, reason: snapshot.error }]} what="The proxy" />
      </Card>
    );
  }
  const capabilities = (await loadCapabilities())?.capabilities;
  return <ProxyOverview proxy={snapshot.proxy} capabilities={capabilities} />;
}
