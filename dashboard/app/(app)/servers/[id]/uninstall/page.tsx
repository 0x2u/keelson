import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { RelayUninstall } from "@/components/servers/RelayCommands";
import { UninstallWizard } from "@/components/servers/UninstallWizard";
import { PageHeader } from "@/components/ui/page";
import { loadServer } from "@/lib/data";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverCrumbs } from "@/lib/nav-core";
import { requireSession } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return entityMetadata("Uninstall the agent", loadServer(id).name);
}

export default async function UninstallAgentPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  const server = loadServer(id);
  // A machine that does not serve traffic has no agent to uninstall from here (it is removed on the computer).
  if (!canRunServices(server)) redirect(`/servers/${encodeURIComponent(id)}/settings`);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        crumbs={serverCrumbs(server, { label: "Settings", href: `/servers/${encodeURIComponent(id)}/settings` }, { label: "Uninstall the agent" })}
        title="Uninstall the agent"
        description="Removes the agent from the server. The containers it started keep running."
      />
      {server.transport === "relay" ? <RelayUninstall serverName={server.name} /> : <UninstallWizard serverId={id} serverName={server.name} host={new URL(server.url).hostname} />}
    </div>
  );
}
