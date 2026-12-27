"use client";

import { ArrowUpCircleIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { updateDatabaseServerAction } from "@/app/postgres-actions";
import { ConfirmDialog, GatedButton, useOpAction } from "@/components/kit/actions";
import { Callout, Spinner } from "@/components/ui/feedback";
import { RelativeTime } from "@/components/ui/time";
import type { DatabaseServerUpdate } from "@/contract/types";
import { runningUpdate, updateFact, updateFailure, updateStep, type ManagedEngine } from "@/lib/postgres-view-core";

const NAMES: Record<ManagedEngine, string> = { postgres: "PostgreSQL", mysql: "MySQL" };

interface UpdatedServer {
  running: boolean;
  server_version?: string;
  update_available?: boolean;
  update?: DatabaseServerUpdate;
}

/** What a managed database server says of the updates of its version: the one that is there, the one that runs, the one that failed. */
export function ServerUpdateCallouts({ serverId, engine, server, canDeploy }: { serverId: string; engine: ManagedEngine; server: UpdatedServer; canDeploy: boolean }) {
  const name = NAMES[engine];
  const running = runningUpdate(server);
  if (running) {
    const step = updateStep(running, name);
    return (
      <Callout tone={step.away ? "warning" : "info"} icon={<Spinner />} title={step.title} role="status">
        {step.text}
      </Callout>
    );
  }
  const failure = updateFailure(server, name);
  return (
    <>
      {failure && (
        <Callout tone="warning" title={failure.title}>
          {failure.text}
        </Callout>
      )}
      {server.update_available && server.running && (
        <Callout tone="info" title={`${name} has an update`} actions={<UpdateDialog serverId={serverId} engine={engine} version={server.server_version} canDeploy={canDeploy} />}>
          The latest fixes for the version it runs. Your data stay where they are.
        </Callout>
      )}
    </>
  );
}

/** How the last update ended, for a Fact; nothing when there was none. */
export function LastUpdate({ update }: { update: DatabaseServerUpdate }) {
  return (
    <>
      {updateFact(update)}
      {update.ended_at && (
        <>
          , <RelativeTime at={update.ended_at} />
        </>
      )}
    </>
  );
}

function UpdateDialog({ serverId, engine, version, canDeploy }: { serverId: string; engine: ManagedEngine; version?: string; canDeploy: boolean }) {
  const [open, setOpen] = useState(false);
  const { pending, error, run, clear } = useOpAction();
  const name = NAMES[engine];
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) clear();
        setOpen(next);
      }}
      trigger={
        <GatedButton canDeploy={canDeploy} size="sm">
          <ArrowUpCircleIcon />
          Update
        </GatedButton>
      }
      title={version ? `Update ${name} ${version}?` : `Update ${name}?`}
      description={`Your databases are backed up first, while everything runs. Then ${name} restarts, and they do not answer for some seconds. If the new release does not start, the one that runs now does.`}
      confirmLabel="Update"
      pending={pending}
      error={error}
      onConfirm={() =>
        run(
          () => updateDatabaseServerAction(serverId, engine),
          () => {
            setOpen(false);
            toast.success(`Updating ${name}`);
          },
        )
      }
    />
  );
}
