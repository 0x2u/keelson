import type { Metadata } from "next";
import { AgentCard } from "@/components/servers/AgentCard";
import { DeleteServerButton } from "@/components/DeleteServerButton";
import { PublicAddressCard } from "@/components/servers/PublicAddressCard";
import { ServerForm } from "@/components/ServerForm";
import { ServicesDomainCard } from "@/components/servers/ServicesDomainCard";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { agentUpdate } from "@/lib/agent-binaries-core";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { loadServer } from "@/lib/data";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverSnapshot } from "@/lib/server-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return entityMetadata("Server settings", loadServer(id).name);
}

/** How the dashboard reaches the server (address and certificates, or the connection the server keeps open), its agent, the domain its projects get, and removing it. */
export default async function SettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const machine = !canRunServices(server);
  const relay = server.transport === "relay";
  const running = snapshot.info?.version ?? null;
  const carried = bundledAgentVersion();

  return (
    <div className="space-y-8">
      {machine ? (
        <section className="max-w-prose space-y-1">
          <h2 className="text-sm font-medium">A computer that connects to Keelson</h2>
          <p className="text-sm text-muted-foreground">
            This machine opened the connection itself and keeps it open, so it has no address, certificates, public IP or services domain here. It does not serve traffic. To update its agent, download the new one on the machine and run{" "}
            <span className="font-mono">keelson-agent connect</span> again; there is nothing to install over SSH.
          </p>
        </section>
      ) : (
        <>
          <AgentCard serverId={id} running={running} carried={carried} state={agentUpdate(running ?? "", carried)} relay={relay} />
          {relay ? (
            <>
              <section className="max-w-prose space-y-1">
                <h2 className="text-sm font-medium">Connects to Keelson</h2>
                <p className="text-sm text-muted-foreground">
                  This server opened the connection itself and keeps it open, so it has no URL, certificates or token to manage here. It runs what you deploy to it and receives images built on other servers.
                </p>
              </section>
              <PublicAddressCard serverId={id} current={server.publicIp} />
            </>
          ) : (
            <ServerForm
              serverId={id}
              initial={{
                name: server.name,
                url: server.url,
                caCert: server.caCert ?? "",
                clientCert: server.clientCert ?? "",
                canDeploy: server.canDeploy,
                hasClientKey: server.hasClientKey,
                publicIp: server.publicIp ?? "",
              }}
            />
          )}
          <ServicesDomainCard serverId={id} current={server.servicesDomain} />
        </>
      )}
      <Card className="max-w-2xl">
        <CardHeader>
          <CardTitle>Remove this server</CardTitle>
          <CardDescription>
            {machine
              ? "Removing the machine revokes its connection: its agent is refused and stops. Nothing is deleted on the computer; delete ~/.keelson there to connect it again as a new machine."
              : relay
                ? "Removing the server revokes its connection: its agent is refused. Running sites, its containers and its files are not affected; to connect it again, run the install command with a new code."
                : "Removing the server only makes this dashboard forget it. Running sites, the agent and its containers are not affected."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-sm">Remove {server.name} from the dashboard.</p>
          <DeleteServerButton serverId={id} name={server.name} link={machine ? "machine" : relay ? "server" : "direct"} />
        </CardContent>
      </Card>
    </div>
  );
}
