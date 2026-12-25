import type { Metadata } from "next";
import { DeleteServerButton, AgentCard, PublicAddressCard, ServicesDomainCard } from "@/components/servers/SettingsCards";
import { ServerForm } from "@/components/servers/ServerForm";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { agentUpdate } from "@/lib/agent-binaries-core";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { loadServer } from "@/lib/data";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverSnapshot } from "@/lib/server-data";
import { requireSession } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return entityMetadata("Server settings", loadServer(id).name);
}

/** How the dashboard reaches the server (address and certificates, or the connection it keeps open), its agent, the domain its projects get, and removing it. */
export default async function SettingsPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession();
  const { id } = await params;
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const machine = !canRunServices(server);
  const relay = server.transport === "relay";
  const running = snapshot.info?.version ?? null;
  const carried = bundledAgentVersion();
  const link = machine ? "machine" : relay ? "server" : "direct";

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="grid min-w-0 gap-6">
        {machine ? (
          <Card>
            <CardHeader
              title="A computer that connects to Keelson"
              description={
                <>
                  This machine opened the connection itself and keeps it open, so it has no address, certificates, public IP or services domain here. It does not serve traffic. To update its agent, download the new one on the machine and run <span className="font-mono text-fg">keelson-agent connect</span> again; there is nothing to install over SSH.
                </>
              }
            />
          </Card>
        ) : (
          <>
            <AgentCard serverId={id} running={running} carried={carried} state={agentUpdate(running ?? "", carried)} relay={relay} />
            {relay ? (
              <>
                <Card>
                  <CardHeader
                    title="Connects to Keelson"
                    description="This server opened the connection itself and keeps it open, so it has no URL, certificates or token to manage here. It runs what you deploy to it and receives images built on other servers."
                  />
                </Card>
                <PublicAddressCard serverId={id} current={server.publicIp} />
              </>
            ) : (
              <ServerForm
                  serverId={id}
                  initial={{ name: server.name, url: server.url, caCert: server.caCert ?? "", clientCert: server.clientCert ?? "", canDeploy: server.canDeploy, hasClientKey: server.hasClientKey, publicIp: server.publicIp ?? "" }}
              />
            )}
            <ServicesDomainCard serverId={id} current={server.servicesDomain} />
          </>
        )}
      </div>
      <aside className="min-w-0">
        <Card className="shadow-[0_0_0_1px_color-mix(in_oklab,var(--danger)_35%,transparent)] lg:sticky lg:top-9">
          <CardHeader title="Danger zone" description={`Remove ${server.name} from the dashboard.`} />
          <CardBody className="grid gap-4">
            <p className="text-[13px] leading-5 text-muted">
              {machine
                ? "Removing the machine revokes its connection: its agent is refused and stops. Nothing is deleted on the computer; delete ~/.keelson there to connect it again as a new machine."
                : relay
                  ? "Removing the server revokes its connection: its agent is refused. Running sites, its containers and its files are not affected; to connect it again, run the install command with a new code."
                  : "Removing the server only makes this dashboard forget it. Running sites, the agent and its containers are not affected."}
            </p>
            <div>
              <DeleteServerButton serverId={id} name={server.name} link={link} />
            </div>
          </CardBody>
        </Card>
      </aside>
    </div>
  );
}
