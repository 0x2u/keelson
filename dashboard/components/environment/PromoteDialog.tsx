"use client";

import { ArrowRightIcon } from "lucide-react";
import { useId, useState } from "react";
import { promoteAction } from "@/app/deployment-actions";
import { ActionError, GatedButton, useOpAction, useOpenOutcome } from "@/components/kit/actions";
import { VersionTag } from "@/components/kit/version";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import type { Ref } from "@/contract/types";
import { shortRef } from "@/lib/format";
import { deploymentToast } from "@/lib/toast-core";

export interface PromoteTarget {
  env: string;
  /** What serves there now. */
  version?: string;
}

/** One side of the plan: what serves in the target environment, now or after. */
function Side({ label, version }: { label: string; version?: string }) {
  return (
    <div className="min-w-0 flex-1 rounded-lg bg-sunken px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--line)]">
      <div className="truncate text-xs text-muted">{label}</div>
      <div className="mt-1.5">{version ? <VersionTag image={version} /> : <span className="text-xs text-faint">Nothing serves</span>}</div>
    </div>
  );
}

/**
 * Deploys to another environment exactly what serves in this one, with no rebuild (the same digest, the same version
 * identifier). The plan is shown before it is asked: which version replaces which.
 */
export function PromoteDialog({ serverId, source, version, targets, initialTo, open, onOpenChange }: { serverId: string; source: Ref; version: string; targets: PromoteTarget[]; initialTo?: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const id = useId();
  const [to, setTo] = useState(initialTo ?? targets[0]?.env ?? "");
  const op = useOpAction();
  const openOutcome = useOpenOutcome();
  const target = targets.find((t) => t.env === to);
  const same = target?.version !== undefined && target.version === version;
  return (
    <Dialog open={open} onOpenChange={(next) => !op.pending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader
          title={`Promote ${source.service} from ${source.env}`}
          description={`The version that serves in ${source.env} goes to the environment you choose, as it is: nothing is rebuilt.`}
        />
        <DialogBody className="grid gap-4">
          {targets.length > 1 && (
            <SelectField id={`${id}-to`} label="Promote to" value={to} onValueChange={setTo} options={targets.map((t) => ({ value: t.env, label: t.env, hint: t.version ? shortRef(t.version) : "nothing serves" }))} />
          )}
          <div className="flex items-stretch gap-2" aria-live="polite">
            <Side label={to ? `In ${to} now` : "Now"} version={target?.version} />
            <span className="flex shrink-0 items-center text-faint">
              <ArrowRightIcon className="size-4" aria-label="becomes" />
            </span>
            <Side label={`After, from ${source.env}`} version={version} />
          </div>
          {same && (
            <Callout tone="info">
              {to} already runs this version. Promoting deploys it again.
            </Callout>
          )}
          <ActionError error={op.error} />
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={op.pending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={op.pending}
            disabled={to === ""}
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
            <ICONS.promote />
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
      <GatedButton needs="deploy" canDeploy={canDeploy} variant="link" size="sm" className="h-auto" onClick={() => setOpen(true)}>
        Promote {source.env} to {target.env}
      </GatedButton>
      {open && <PromoteDialog serverId={serverId} source={source} version={version} targets={[target]} open={open} onOpenChange={setOpen} />}
    </>
  );
}
