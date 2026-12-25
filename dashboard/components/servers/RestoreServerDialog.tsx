"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { readServerBackupAction, restoreServerAction } from "@/app/server-backup-actions";
import { AgeKeyField } from "@/components/databases/AgeKeyField";
import { ActionError, GatedButton, useOpAction } from "@/components/kit/actions";
import { ProjectIssues } from "@/components/projects/ProjectIssues";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/form";
import type { ServerBackup, ServerRestore } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { keyInput } from "@/lib/database-restore-core";
import { shortRef } from "@/lib/format";
import { serviceHref } from "@/lib/nav-core";
import { restoreLines, restoreRefused, serverBackupLabel } from "@/lib/server-backup-core";

/**
 * Puts a backup of a server back on this one, in two steps: the backup is opened and what restoring it changes is listed,
 * then it is restored. The age secret key lives in this component's state between the two, and is cleared when the restore
 * is sent and whenever the dialog closes.
 */
export function RestoreServerDialog({ serverId, name, items, canDeploy }: { serverId: string; name: string; items: ServerBackup[]; canDeploy: boolean }) {
  const base = useId();
  const op = useOpAction();
  const [open, setOpen] = useState(false);
  const [backup, setBackup] = useState(items[0]?.key ?? "");
  const [identity, setIdentity] = useState("");
  const [tried, setTried] = useState(false);
  const [found, setFound] = useState<ServerRestore | null>(null);
  const problem = keyInput(identity).problem;
  const refused = found !== null && !found.applied && restoreRefused(found);

  function reset() {
    op.clear();
    setIdentity("");
    setTried(false);
    setFound(null);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (op.pending || found?.applied) return;
    if (found) {
      if (!refused) op.run(() => restoreServerAction(serverId, backup, identity), (r) => { setIdentity(""); setFound(r); });
      return;
    }
    setTried(true);
    if (problem === undefined) op.run(() => readServerBackupAction(serverId, backup, identity), setFound);
  }

  return (
    <>
      <GatedButton canDeploy={canDeploy} variant="ghost" onClick={() => { reset(); setBackup(items[0]?.key ?? ""); setOpen(true); }}>
        Restore…
      </GatedButton>
      <Dialog open={open} onOpenChange={(next) => { if (op.pending) return; if (!next) reset(); setOpen(next); }}>
        <DialogContent size="lg">
          <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
            <DialogHeader
              title={found?.applied ? `${name} is restored` : `Restore a server on ${name}`}
              description={found?.applied ? "Its configuration and its secrets are in place. Nothing runs yet." : "Puts back the configuration, the projects and the secrets of a backup, its own or another server's. Nothing is deployed and no data is touched."}
            />
            <DialogBody className="grid gap-5">
              {found === null ? (
                <>
                  <SelectField id={`${base}-backup`} label="Backup" value={backup} onValueChange={setBackup} options={items.map((b) => ({ value: b.key, label: serverBackupLabel(b) }))} />
                  <AgeKeyField id={`${base}-key`} value={identity} onChange={setIdentity} problem={problem} showError={tried} />
                </>
              ) : found.applied ? (
                <Next restore={found} />
              ) : (
                <>
                  <ul className="list-disc space-y-1 pl-4 text-[13px] text-muted">
                    {restoreLines(found).map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  {found.issues.length > 0 && <ProjectIssues issues={found.issues} />}
                  {found.projects.some((p) => p.state !== "new") && <Callout tone="info">What is here now is backed up first when this server has a key.</Callout>}
                </>
              )}
              <ActionError error={op.error} />
            </DialogBody>
            <DialogFooter>
              {found?.applied ? (
                <Button type="button" variant="primary" onClick={() => { reset(); setOpen(false); }}>
                  Done
                </Button>
              ) : (
                <>
                  <Button type="button" variant="ghost" disabled={op.pending} onClick={() => (found ? setFound(null) : setOpen(false))}>
                    {found ? "Back" : "Cancel"}
                  </Button>
                  <Button type="submit" variant={found ? "danger" : "primary"} loading={op.pending} disabled={refused}>
                    {found ? "Restore" : "Look inside"}
                  </Button>
                </>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** What is left to do, in order: the proxy, the data, the services with the version each ran. */
function Next({ restore }: { restore: ServerRestore }) {
  return (
    <div className="grid gap-4 text-[13px] text-muted">
      <ol className="list-decimal space-y-1 pl-4">
        <li>Start the proxy in the Proxy tab, if this machine does not have it yet.</li>
        <li>Deploy each service, databases first, then restore their data from their own backups.</li>
        <li>Point the DNS records at this machine.</li>
      </ol>
      {restore.serving.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-semibold text-fg">What ran when the backup was made</h3>
          <ul className="divide-y rounded-lg border">
            {restore.serving.map((s) => (
              <li key={refKey(s)} className="flex items-baseline justify-between gap-4 px-3 py-2">
                <Link href={serviceHref(s)} className="min-w-0 truncate font-medium text-fg hover:underline">
                  {refKey(s)}
                </Link>
                <span className="min-w-0 truncate font-mono text-xs" title={s.version}>
                  {shortRef(s.version)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
