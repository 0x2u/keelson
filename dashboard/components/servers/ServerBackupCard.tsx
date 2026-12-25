"use client";

import { useState } from "react";
import { toast } from "sonner";
import { backUpServerAction, setServerBackupAction } from "@/app/server-backup-actions";
import { SaveProblems } from "@/components/config/FormParts";
import { toastSaved } from "@/components/config/saved-toast";
import { ActionError, GatedButton, useOpAction } from "@/components/kit/actions";
import { RestoreServerDialog } from "@/components/servers/RestoreServerDialog";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "@/components/ui/card";
import { FactRows } from "@/components/ui/data";
import { Callout } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import { RelativeTime } from "@/components/ui/time";
import type { ServerBackups } from "@/contract/types";
import { formatBytes } from "@/lib/format";
import { backupSummary, OFF, scheduleChoices } from "@/lib/server-backup-core";

/** The backups of the server itself: how often, how they go, making one now and putting one back. */
export function ServerBackupCard({ serverId, name, baseHash, backups, canDeploy }: { serverId: string; name: string; baseHash: string; backups: ServerBackups; canDeploy: boolean }) {
  const save = useOpAction();
  const now = useOpAction();
  const saved = backups.scheduled ? (backups.schedule ?? OFF) : OFF;
  // What the operator chose and has not saved. A restore changes the file under this card, whose dialog must outlive it: no key.
  const [chosen, setChosen] = useState<string | null>(null);
  const schedule = chosen ?? saved;
  const keyless = backups.recipients === 0;
  const failed = backups.last_run && !backups.last_run.ok ? backups.last_run : undefined;
  const last = backups.last_success;
  return (
    <Card id="server-backup">
      <CardHeader
        title="Backup of this server"
        description="Its configuration, its projects and their secrets: what a new machine needs to take its place. Databases and volumes have their own backups; images are built or pulled again."
        actions={<StatusBadge view={backupSummary(backups)} />}
      />
      <CardBody className="grid gap-4">
        <SelectField
          id="server-backup-schedule"
          label="How often"
          hint={keyless ? "Save a key in Backups above first: the backup holds secrets and is only kept encrypted." : `Encrypted to the key above and sent to the same place. The newest ${backups.keep} stay.`}
          value={schedule}
          onValueChange={setChosen}
          options={scheduleChoices(backups.schedule)}
          disabled={keyless}
          className="max-w-md"
        />
        {backups.scheduled && !backups.off_server && (
          <Callout tone="warning" title="These backups stay on this server">
            They are lost with it. Choose an s3 connection in Backups above.
          </Callout>
        )}
        {failed && (
          <Callout tone="danger" title="The last backup failed">
            {failed.error} It is tried again every hour.
          </Callout>
        )}
        {(last || backups.next_run) && (
          <FactRows
            rows={[
              ...(last ? [{ key: "last", label: "Last backup", value: <><RelativeTime at={last.started_at} /> · {formatBytes(last.size_bytes ?? 0)}</> }] : []),
              ...(backups.next_run ? [{ key: "next", label: "Next", value: <RelativeTime at={backups.next_run} future /> }] : []),
              { key: "stored", label: "Stored", value: backups.unreachable?.length ? `${backups.unreachable.join(", ")} cannot be read` : backups.destinations.join(", ") },
            ]}
          />
        )}
        <SaveProblems issues={save.failure?.issues ?? []} message={save.error ?? undefined} />
        <ActionError error={now.error} />
      </CardBody>
      <CardFooter>
        {backups.items.length > 0 && <RestoreServerDialog serverId={serverId} name={name} items={backups.items} canDeploy={canDeploy} />}
        <GatedButton
          canDeploy={canDeploy}
          disabled={keyless || backups.running}
          loading={now.pending}
          onClick={() =>
            now.run(
              () => backUpServerAction(serverId),
              (run) => (run.ok ? toast.success("The server is backed up", { description: `${formatBytes(run.size_bytes ?? 0)}, ${run.projects ?? 0} project${run.projects === 1 ? "" : "s"}` }) : toast.error("The backup failed", { description: run.error })),
            )
          }
        >
          <ICONS.backup />
          Back up now
        </GatedButton>
        <Button variant="primary" disabled={!canDeploy || schedule === saved} loading={save.pending} onClick={() => save.run(() => setServerBackupAction(serverId, baseHash, schedule), (o) => { setChosen(null); toastSaved(o, schedule === OFF ? "Backup of the server off" : "Backup of the server on", null); })}>
          Save
        </Button>
      </CardFooter>
    </Card>
  );
}
