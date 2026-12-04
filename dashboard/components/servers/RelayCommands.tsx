"use client";

import { CircleCheckIcon, RefreshCwIcon } from "lucide-react";
import { ActionError } from "@/components/kit/actions";
import { WizardCard } from "@/components/servers/install";
import { useConnectCode } from "@/components/servers/useConnectCode";
import { StatusDot } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code";
import { Callout } from "@/components/ui/feedback";
import { updateMessage, type UpdateProgress } from "@/lib/relay-update-core";

/**
 * Updating the agent of a server that connects out: it cannot be reached over SSH from here, so the dashboard makes a
 * one-time code and shows the command that downloads this dashboard's agent with it. The code is shown once.
 */
export function RelayUpdate({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { code, error, pending, create, expired, update, recheck } = useConnectCode("upgrade", serverId);
  const updated = update?.state === "updated";
  return (
    <WizardCard
      title={`Update ${serverName} from the server`}
      description="Run one command on the server. It downloads the agent this dashboard carries, replaces the one that runs, restarts it and keeps its settings, projects and secrets. Running containers are not touched, and the server connects again by itself."
      footer={
        <Button type="button" onClick={create} loading={pending} variant={code && !expired && !updated ? "secondary" : "primary"}>
          <RefreshCwIcon />
          {code ? "Make another command" : "Make the update command"}
        </Button>
      }
    >
      {error && <ActionError error={error} />}
      {code && !updated && !expired && (
        <div className="grid gap-3">
          <p className="text-[13px] font-medium">Run this on the server, as a user that can use sudo:</p>
          <CodeBlock value={code.line} label="the command" wrap />
          <p className="text-xs leading-5 text-muted">The command carries a one-time code: it expires in 30 minutes and is not shown again, and it can only download the agent for this server. Nothing secret is printed on the server.</p>
        </div>
      )}
      {code && !updated && expired && (
        <Callout tone="warning" title="The code expired">
          A code works for 30 minutes. Make a new one.
        </Callout>
      )}
      {code && <UpdateStatus update={update} onRecheck={recheck} />}
    </WizardCard>
  );
}

/** What the dashboard saw of the update since the command was made. */
function UpdateStatus({ update, onRecheck }: { update: UpdateProgress | null; onRecheck: () => void }) {
  if (update?.state === "updated") {
    return (
      <p role="status" className="flex items-center gap-2 rounded-xl bg-success-soft px-4 py-3 text-[13px] font-medium text-success-text">
        <CircleCheckIcon className="size-4" aria-hidden />
        {updateMessage(update)}
      </p>
    );
  }
  if (update?.state === "timeout") {
    return (
      <Callout
        tone="warning"
        title={updateMessage(update)}
        actions={
          <Button type="button" size="sm" onClick={onRecheck}>
            Check again
          </Button>
        }
      >
        {update.running === null ? "The server does not answer." : `It still runs ${update.running}.`}
      </Callout>
    );
  }
  return (
    <p role="status" className="flex items-center gap-3 rounded-xl bg-accent-soft px-4 py-3 text-[13px]">
      <StatusDot tone="info" live />
      {update ? updateMessage(update) : "Waiting for the update"}
    </p>
  );
}

/**
 * Removing the agent of a server that connects out: the command to run there. The dashboard has no way into the server.
 * Forgetting the server here is a separate step.
 */
export function RelayUninstall({ serverName }: { serverName: string }) {
  return (
    <WizardCard
      title={`Uninstall the agent of ${serverName}`}
      description={
        <>
          Run this on the server. The services it started keep running; nothing deploys or restarts them any more. Add <span className="font-mono text-fg">--dry-run</span> to see what it would do.
        </>
      }
    >
      <div className="grid gap-2">
        <p className="text-[13px] font-medium">Remove the agent, keep its settings and data</p>
        <CodeBlock value="sudo keelson-agent uninstall" label="the command" />
        <p className="text-xs text-muted">The project files, secrets and history stay on the server.</p>
      </div>
      <div className="grid gap-2">
        <p className="text-[13px] font-medium text-danger-text">Remove the agent and everything it keeps</p>
        <CodeBlock value="sudo keelson-agent uninstall --purge" label="the command" />
        <p className="text-xs text-muted">Also deletes the project files, secrets, data and the service account. This cannot be undone.</p>
      </div>
      <Callout tone="muted">The command does not tell this dashboard: afterwards, remove the server from its Settings page.</Callout>
    </WizardCard>
  );
}
