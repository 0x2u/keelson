"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { recoveryDrillAction, startRecoveryDrillAction } from "@/app/server-backup-actions";
import { AgeKeyField } from "@/components/databases/AgeKeyField";
import { ActionError, GatedButton, useOpAction } from "@/components/kit/actions";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "@/components/ui/card";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Indeterminate } from "@/components/ui/feedback";
import { RelativeTime } from "@/components/ui/time";
import type { RecoveryDrill } from "@/contract/types";
import { keyInput } from "@/lib/database-restore-core";
import { drillRows, drillSummary, drillTime } from "@/lib/recovery-drill-core";

const POLL_MS = 2000;

/**
 * What would come back if this machine was lost, tried for real from the copies that are elsewhere. The age secret key lives
 * in the dialog's state until the request is sent, and is cleared then; no unlock is needed, nothing in place is touched.
 */
export function RecoveryDrillCard({ serverId, name, last, canDeploy }: { serverId: string; name: string; last: RecoveryDrill; canDeploy: boolean }) {
  const id = useId();
  const op = useOpAction();
  const [followed, setFollowed] = useState<RecoveryDrill | null>(null);
  const [open, setOpen] = useState(false);
  const [identity, setIdentity] = useState("");
  const [tried, setTried] = useState(false);
  const drill = followed ?? last;
  const problem = keyInput(identity).problem;
  const rows = drillRows(drill);
  const time = drill.running ? null : drillTime(drill);

  // Follow a running drill, whoever started it. A read that fails is tried again: the drill goes on without the dashboard.
  useEffect(() => {
    if (!drill.running) return;
    let live = true;
    const timer = setTimeout(async () => {
      const out = await recoveryDrillAction(serverId);
      if (live) setFollowed(out.ok ? out.value : { ...drill });
    }, POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [drill, serverId]);

  function close() {
    setOpen(false);
    setIdentity("");
    setTried(false);
    op.clear();
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTried(true);
    if (problem !== undefined || op.pending) return;
    op.run(() => startRecoveryDrillAction(serverId, identity), (started) => { setFollowed(started); close(); });
  }

  return (
    <Card id="recovery-drill">
      <CardHeader
        title="If this server was lost"
        description="Tries to bring back its configuration, its databases and its volumes from the copies kept elsewhere, in throwaway places. What runs is not touched."
        actions={<StatusBadge view={drillSummary(drill)} />}
      />
      {(drill.running || rows.length > 0) && (
        <CardBody className="grid gap-3">
          {drill.running ? (
            <Indeterminate label="Recovery drill running" />
          ) : (
            drill.ended_at && (
              <p className="text-[13px] text-muted">
                Tried <RelativeTime at={drill.ended_at} />.{time && ` Restoring took ${time}, one after the other.`}
              </p>
            )
          )}
          {rows.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {rows.map((r) => (
                <li key={r.key} className="grid gap-0.5 px-3 py-2 text-[13px] leading-5">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="min-w-0 truncate font-medium text-fg">{r.title}</span>
                    <StatusBadge view={r.view} />
                  </div>
                  <p className="text-muted [overflow-wrap:anywhere]">{r.detail}</p>
                  {r.backupAt && (
                    <p className="text-xs text-faint">
                      Copy made <RelativeTime at={r.backupAt} />: what was written since would be lost.{r.took && ` Tried in ${r.took}.`}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      )}
      <CardFooter>
        <GatedButton canDeploy={canDeploy} disabled={drill.running} onClick={() => setOpen(true)}>
          {drill.ended_at ? "Try again" : "Try it"}
        </GatedButton>
      </CardFooter>
      <Dialog open={open} onOpenChange={(next) => { if (!op.pending && !next) close(); }}>
        <DialogContent>
          <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
            <DialogHeader title={`Try to bring ${name} back`} description="The server cannot read its own backups: only your key opens them. It is held in memory while the drill runs, then forgotten." />
            <DialogBody className="grid gap-4">
              <AgeKeyField id={`${id}-key`} value={identity} onChange={setIdentity} problem={problem} showError={tried} disabled={op.pending} what="backups" />
              <ActionError error={op.error} />
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={op.pending} onClick={close}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={op.pending}>
                Start
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
