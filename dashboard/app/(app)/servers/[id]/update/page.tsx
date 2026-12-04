import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { RelayUpdate } from "@/components/servers/RelayCommands";
import { SshInstallWizard } from "@/components/servers/SshInstallWizard";
import { CodeBlock } from "@/components/ui/code";
import { Callout } from "@/components/ui/feedback";
import { PageHeader, TextLink } from "@/components/ui/page";
import { agentUpdate } from "@/lib/agent-binaries-core";
import { bundledAgentVersion } from "@/lib/agent-binaries";
import { loadServer } from "@/lib/data";
import { canRunServices } from "@/lib/machine-core";
import { entityMetadata } from "@/lib/metadata";
import { serverCrumbs } from "@/lib/nav-core";
import { releaseCheck } from "@/lib/release-check";
import { updateCommand } from "@/lib/release-check-core";
import { serverSnapshot } from "@/lib/server-data";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return entityMetadata("Update the agent", loadServer(id).name);
}

export default async function UpdateAgentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const server = loadServer(id);
  // A machine that does not serve traffic is updated on the machine itself: nothing to offer here.
  if (!canRunServices(server)) redirect(`/servers/${encodeURIComponent(id)}/settings`);
  const relay = server.transport === "relay";
  const snapshot = await serverSnapshot(id);
  const running = snapshot.info?.version ?? "";
  const carried = bundledAgentVersion();
  const state = agentUpdate(running, carried);
  // Only a dashboard that is behind needs the command: the check may call GitHub, so it is not made for the other states.
  const release = state === "newer" ? await releaseCheck() : null;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        crumbs={serverCrumbs(server, { label: "Update the agent" })}
        title="Update the agent"
        description={
          <>
            Running <span className="font-mono text-fg">{running || "unknown"}</span>, this dashboard carries <span className="font-mono text-fg">{carried ?? "unknown"}</span>.
            {state === "current" && (relay ? " Updating again reinstalls the same version." : " Updating again reinstalls the same version and renews this dashboard's client certificate.")}
          </>
        }
      />
      <div className="grid gap-6">
        {state === "newer" ? (
          <Callout tone="warning" title="Newer than this dashboard">
            <div className="grid gap-3">
              <p>
                The agent runs a newer version than the one this dashboard carries, and replacing it would be a downgrade. Update the dashboard first (back it up in <TextLink href="/settings/backup">Settings, Backup</TextLink>), then update the agent here.
              </p>
              {release?.status === "newer" && release.latest ? (
                <>
                  <p>
                    Run this on the machine that hosts the dashboard to update it to {release.latest.tag}; <TextLink href="/settings#settings-about">Settings, About</TextLink> has the steps.
                  </p>
                  <CodeBlock value={updateCommand(release.latest.tag)} label="the update command" />
                </>
              ) : (
                <p>
                  <TextLink href="/settings#settings-about">Settings, About</TextLink> shows the latest release and how to update to it.
                </p>
              )}
            </div>
          </Callout>
        ) : (
          <>
            {!relay && snapshot.info === undefined && (
              <Callout tone="warning" title="The agent does not answer">
                {snapshot.error ?? "No answer."} Updating over SSH can still work, and replaces the agent with a fresh copy.
              </Callout>
            )}
            {relay ? <RelayUpdate serverId={id} serverName={server.name} /> : <SshInstallWizard upgrade={{ serverId: id, host: new URL(server.url).hostname }} />}
          </>
        )}
      </div>
    </div>
  );
}
