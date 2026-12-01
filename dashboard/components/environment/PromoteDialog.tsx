"use client";

import { ArrowRightIcon } from "lucide-react";
import { useState } from "react";
import { promoteAction } from "@/app/deployment-actions";
import { GatedButton } from "@/components/GatedButton";
import { useOpAction } from "@/components/useOpAction";
import { Notice } from "@/components/states";
import { StepUpAction } from "@/components/unlock";
import { useOpenOutcome } from "@/components/outcome-toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Ref } from "@/contract/types";
import { shortRef } from "@/lib/format";
import { deploymentToast } from "@/lib/toast-core";

export interface PromoteTarget {
  env: string;
  /** What serves there now. */
  version?: string;
}

/**
 * Deploys to another environment exactly what serves in this one, with no rebuild (the same digest, the same version
 * identifier). The plan is shown before it is asked: which version replaces which.
 */
export function PromoteDialog({ serverId, source, version, targets, initialTo, open, onOpenChange }: { serverId: string; source: Ref; version: string; targets: PromoteTarget[]; initialTo?: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [to, setTo] = useState(initialTo ?? targets[0]?.env ?? "");
  const op = useOpAction();
  const openOutcome = useOpenOutcome();
  const target = targets.find((t) => t.env === to);
  const same = target?.version !== undefined && target.version === version;
  return (
    <Dialog open={open} onOpenChange={(next) => !op.pending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Promote {source.service} from {source.env}
          </DialogTitle>
          <DialogDescription>The version that serves in {source.env} goes to the environment you choose, as it is: nothing is rebuilt.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {targets.length > 1 && (
            <div className="space-y-2">
              <label htmlFor="promote-to" className="text-sm font-medium">
                Promote to
              </label>
              <select id="promote-to" value={to} onChange={(e) => setTo(e.target.value)} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
                {targets.map((t) => (
                  <option key={t.env} value={t.env}>
                    {t.env}
                  </option>
                ))}
              </select>
            </div>
          )}
          <p className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-3 font-mono text-xs" aria-live="polite">
            <span>{target?.version ? shortRef(target.version) : "nothing"}</span>
            <ArrowRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
            <span>{shortRef(version)}</span>
            <span className="font-sans text-muted-foreground">in {to}</span>
          </p>
          {same && <Notice tone="info">{to} already runs this version. Promoting deploys it again.</Notice>}
          {op.error && (
            <Notice title="Not promoted">
              {op.error}
              <StepUpAction error={op.error} />
            </Notice>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={op.pending}>
            Cancel
          </Button>
          <Button
            disabled={op.pending || to === ""}
            onClick={() =>
              op.run(
                () => promoteAction(serverId, source, to),
                (d) => {
                  onOpenChange(false);
                  openOutcome(deploymentToast("promotion", { deploymentId: d.id, service: `${source.service} to ${to}`, from: target?.version ? shortRef(target.version) : undefined, to: shortRef(version) }));
                },
              )
            }
          >
            {op.pending ? "Promoting…" : `Promote to ${to}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A button that opens the promotion of one service from one environment to another (the matrix of environments). */
export function PromoteButton({ serverId, source, version, target, canDeploy }: { serverId: string; source: Ref; version: string; target: PromoteTarget; canDeploy: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <GatedButton canDeploy={canDeploy} variant="link" size="sm" className="h-auto p-0" onClick={() => setOpen(true)}>
        Promote {source.env} to {target.env}
      </GatedButton>
      {open && <PromoteDialog serverId={serverId} source={source} version={version} targets={[target]} open={open} onOpenChange={setOpen} />}
    </>
  );
}
