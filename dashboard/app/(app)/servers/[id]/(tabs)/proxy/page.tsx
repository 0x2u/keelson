import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CantTell } from "@/components/kit/unanswered";
import { EnableProxy } from "@/components/servers/EnableProxy";
import { ProxyOverview } from "@/components/servers/ProxyOverview";
import { Card } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { loadCapabilities } from "@/lib/capabilities";
import { proxyTab } from "@/lib/proxy-enable-core";
import { readProxyStatus } from "@/lib/proxy-enable";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverHref } from "@/lib/nav-core";
import { serverAgent, serverSnapshot } from "@/lib/server-data";
import { requireSession } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await requireSession({ role: "read" });
  const { id } = await params;
  const { server } = await serverSnapshot(id);
  return entityMetadata("Proxy", server.name);
}

/**
 * The reverse proxy: routes, hosts and whether what runs is what the agent generates. Reads the snapshot and the capabilities
 * registry. A server with no proxy gets the card that enables it (the agent's status says there is none).
 */
export default async function ProxyPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession({ role: "read" });
  const { id } = await params;
  const snapshot = await serverSnapshot(id);
  if (!canRunServices(snapshot.server)) redirect(serverHref(id));
  const agent = serverAgent(id);
  const status = snapshot.reach === "up" ? await readProxyStatus(agent) : null;
  const tab = proxyTab(status);
  const enable = { serverId: id, serverName: snapshot.server.name, canDeploy: snapshot.server.canDeploy, tab };

  // The snapshot is refreshed by the agent's events and may be a moment behind a proxy that was just enabled: when the agent says
  // there is a proxy, what the snapshot lacks is read now.
  const proxy = snapshot.proxy ?? (tab.kind === "ready" || tab.kind === "repair" ? await agent.get("GET /v2/server/proxy", {}).catch(() => undefined) : undefined);
  const capabilities = proxy ? (await loadCapabilities())?.capabilities : undefined;
  const overview = proxy ? <ProxyOverview proxy={proxy} capabilities={capabilities} status={typeof status === "object" && status !== null ? status : undefined} /> : null;

  if (tab.kind === "enable") return <EnableProxy {...enable} />;
  if (overview) return <EnableProxy {...enable}>{overview}</EnableProxy>;
  if (tab.kind === "unsupported") {
    return (
      <Callout tone="muted" role="status" title="This agent cannot start the proxy for you">
        Update the agent of this server to enable the proxy from the dashboard, or start Caddy by hand and add <code>platform.proxy</code> to the server file.
      </Callout>
    );
  }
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
