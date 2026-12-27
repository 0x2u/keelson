import type { Metadata } from "next";
import { Suspense } from "react";
import type { ServerCredentials as AgentRotation, ServerInfo } from "@/contract/types";
import { BackupDefaultsCard } from "@/components/servers/BackupDefaultsCard";
import { CredentialsCard, type CredentialsCardProps } from "@/components/servers/CredentialsCard";
import { DeleteServerButton, AgentCard, PublicAddressCard, ServicesDomainCard } from "@/components/servers/SettingsCards";
import { RecoveryDrillCard } from "@/components/servers/RecoveryDrillCard";
import { ServerBackupCard } from "@/components/servers/ServerBackupCard";
import { ServerForm } from "@/components/servers/ServerForm";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/feedback";
import { agentFor } from "@/lib/agent";
import { agentUpdate } from "@/lib/agent-binaries-core";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { loadServer } from "@/lib/data";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { isTooOld } from "@/lib/rotation-core";
import { loadCapabilities } from "@/lib/project-data";
import { recoveryDrill, serverBackups, serverSnapshot } from "@/lib/server-data";
import { certificateEnd, pendingRotation, type ServerCredentials } from "@/lib/servers";
import { requireSession } from "@/lib/session";
import { backupDefaults, canBackUpVolumes, destinationChoice, destinationsText } from "@/lib/volume-backup-core";
import { serverDocument } from "@/lib/volume-backup-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return entityMetadata("Server settings", loadServer(id).name);
}

/** What the Credentials card shows, asked of the server itself: an agent too old to rotate has no such path. */
async function credentialsProps(server: ServerCredentials, info: ServerInfo | undefined): Promise<CredentialsCardProps> {
  let rotation: AgentRotation | "old" | null = null;
  if (info) {
    try {
      rotation = await agentFor(server).get("GET /v2/server/credentials", { fresh: true });
    } catch (err) {
      if (isTooOld(err)) rotation = "old";
    }
  }
  const clientEnd = certificateEnd(server.clientCert);
  const ends = [
    ["Server certificate", info?.certificates?.server_not_after],
    ["Certificate authority", info?.certificates?.ca_not_after],
    ["Dashboard certificate", clientEnd === undefined ? undefined : new Date(clientEnd).toISOString()],
  ] as const;
  let unavailable: string | null = null;
  if (server.unreadable) unavailable = "The stored credentials cannot be read with this master key: remove the server and add it again.";
  else if (server.deploySecret === null) unavailable = "The dashboard has no deploy secret for this server, and only a request signed with it can rotate: add it first.";
  else if (rotation === "old") unavailable = "Update the agent on this server to rotate its credentials from here.";
  else if (rotation === null) unavailable = "The server does not answer: credentials are rotated while it does.";
  return {
    serverId: server.id,
    name: server.name,
    direct: server.transport === "direct",
    unavailable,
    unfinished: pendingRotation(server.id) !== null,
    rotatedAt: rotation === null || rotation === "old" ? undefined : (rotation.rotated_at ?? null),
    certificates: ends.flatMap(([label, expires]) => (expires === undefined ? [] : [{ label, expires }])),
  };
}

/** The backup key of the server, from its file, and the backups of the server itself; nothing for an agent that has none to set or a file that cannot be read. */
async function BackupDefaults({ server, connections }: { server: ServerCredentials; connections: string[] }) {
  if (!canBackUpVolumes(await loadCapabilities(server.id))) return null;
  const file = await serverDocument(server.id);
  if (!file) return null;
  const target = backupDefaults(file.doc);
  // An agent without them answers that it has no such path: the card is not there.
  const [{ data: own }, { data: drill }] = await Promise.all([serverBackups(server.id), recoveryDrill(server.id)]);
  return (
    <>
      <BackupDefaultsCard key={file.hash} serverId={server.id} baseHash={file.hash} recipients={target.recipients} destination={destinationChoice(target.destinations)} written={destinationsText(target.destinations)} connections={connections} canDeploy={server.canDeploy} />
      {own && <ServerBackupCard serverId={server.id} name={server.name} baseHash={file.hash} backups={own} canDeploy={server.canDeploy} />}
      {drill && <RecoveryDrillCard serverId={server.id} name={server.name} last={drill} canDeploy={server.canDeploy} />}
    </>
  );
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

  const credentials = <CredentialsCard {...await credentialsProps(server, snapshot.info)} />;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="grid min-w-0 gap-6">
        {machine ? (
          <>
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
            {credentials}
          </>
        ) : (
          <>
            <AgentCard serverId={id} running={running} carried={carried} state={agentUpdate(running ?? "", carried)} relay={relay} />
            {relay ? (
              <>
                <Card>
                  <CardHeader
                    title="Connects to Keelson"
                    description="This server opened the connection itself and keeps it open, so it has no URL or certificates to enter here. It runs what you deploy to it and receives images built on other servers."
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
            {snapshot.info && (
              <Suspense fallback={<Skeleton aria-hidden className="h-64 w-full rounded-xl" />}>
                <BackupDefaults server={server} connections={snapshot.connections.filter((c) => c.type === "s3" && c.defined).map((c) => c.name)} />
              </Suspense>
            )}
            {credentials}
          </>
        )}
      </div>
      <aside className="min-w-0">
        <Card className="shadow-[0_0_0_1px_color-mix(in_oklab,var(--danger)_35%,transparent)] lg:sticky lg:top-20">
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
