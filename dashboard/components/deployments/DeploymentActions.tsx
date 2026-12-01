"use client";

import { useState } from "react";
import { MoreHorizontalIcon } from "lucide-react";
import { toast } from "sonner";
import { approveAction, cancelAction, rejectAction, retryAction, rollbackAction } from "@/app/deployment-actions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DisabledWithReason } from "@/components/GatedButton";
import { PromoteDialog, type PromoteTarget } from "@/components/environment/PromoteDialog";
import { useOpenOutcome } from "@/components/outcome-toast";
import { Notice } from "@/components/states";
import { StepUpAction } from "@/components/unlock";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useOpAction } from "@/components/useOpAction";
import type { Ref } from "@/contract/types";
import type { DeploymentAction, DeploymentActionId } from "@/lib/deployment-view-core";
import { shortRef } from "@/lib/format";
import { deploymentToast } from "@/lib/toast-core";

interface Props {
  serverId: string;
  deploymentId: string;
  /** The service the deployment belongs to. */
  service: Ref;
  version: string;
  previousVersion?: string;
  actions: DeploymentAction[];
  targets: PromoteTarget[];
}

/** Approve or reject: the operator may say why, and the comment stays with the approval and in the audit log. */
function DecisionDialog({ kind, open, onOpenChange, pending, error, onDecide }: { kind: "approve" | "reject"; open: boolean; onOpenChange: (open: boolean) => void; pending: boolean; error: string | null; onDecide: (comment: string) => void }) {
  const [comment, setComment] = useState("");
  const approving = kind === "approve";
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{approving ? "Approve this deployment?" : "Reject this deployment?"}</DialogTitle>
          <DialogDescription>{approving ? "It goes out now: the new version is started, checked healthy, and takes traffic." : "It is cancelled and nothing changes in the environment."}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <label htmlFor="decision-comment" className="text-sm font-medium">
            Comment (optional)
          </label>
          <Textarea id="decision-comment" value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} />
          {error && (
            <Notice title={approving ? "Not approved" : "Not rejected"}>
              {error}
              <StepUpAction error={error} />
            </Notice>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button variant={approving ? "default" : "destructive"} onClick={() => onDecide(comment.trim())} disabled={pending}>
            {approving ? "Approve" : "Reject"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What can be done to a deployment: cancel, approve, reject, retry, roll back, promote. What cannot is disabled, with the reason. */
export function DeploymentActions({ serverId, deploymentId, service: ref, version, previousVersion, actions, targets }: Props) {
  const [open, setOpen] = useState<DeploymentActionId | null>(null);
  const op = useOpAction();
  const openOutcome = useOpenOutcome();
  const close = () => setOpen(null);
  const confirm = (id: DeploymentActionId) => open === id;

  function done(message: string) {
    return () => {
      toast.success(message);
      close();
    };
  }

  // One button leads the state: approve while waiting for a decision, cancel while it runs, roll back or retry once it is over.
  // Whatever else is possible sits in the menu, each item saying why when it cannot be used.
  const visibleIds: DeploymentActionId[] = actions.some((a) => a.id === "approve") ? ["approve", "reject"] : actions.some((a) => a.id === "cancel") ? ["cancel"] : actions.some((a) => a.id === "rollback") ? ["rollback"] : ["retry"];
  const visible = actions.filter((a) => visibleIds.includes(a.id));
  const more = actions.filter((a) => !visibleIds.includes(a.id));

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Actions on this deployment">
        {visible.map((a) => {
          const button = (
            <Button key={a.id} variant={a.id === "approve" || a.id === "retry" ? "default" : "outline"} disabled={!a.enabled || op.pending} onClick={() => setOpen(a.id)} data-action={a.id}>
              {a.label}
            </Button>
          );
          return a.enabled ? button : (
            <DisabledWithReason key={a.id} reason={a.note ?? "Not available"}>
              {button}
            </DisabledWithReason>
          );
        })}
        {more.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="More actions on this deployment">
                <MoreHorizontalIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              {more.map((a) => (
                <DropdownMenuItem key={a.id} disabled={!a.enabled || op.pending} onSelect={() => setOpen(a.id)} data-action={a.id} className="flex-col items-start gap-0">
                  <span>{a.label}</span>
                  {!a.enabled && a.note && <span className="text-xs whitespace-normal text-muted-foreground">{a.note}</span>}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <ConfirmDialog open={confirm("cancel")} onOpenChange={(o) => !o && close()} title="Cancel this deployment?" description="It stops where it is. What serves now is not touched." confirmLabel="Cancel deployment" destructive pending={op.pending} error={op.error} onConfirm={() => op.run(() => cancelAction(serverId, ref.project, deploymentId), done("Deployment cancelled"))} />
      <ConfirmDialog open={confirm("retry")} onOpenChange={(o) => !o && close()} title="Retry this deployment?" description={`${shortRef(version)} is deployed again as a new deployment you can follow.`} confirmLabel="Retry" pending={op.pending} error={op.error} onConfirm={() => op.run(() => retryAction(serverId, ref.project, deploymentId), (d) => { close(); openOutcome(deploymentToast("deploy", { deploymentId: d.id, service: ref.service, to: shortRef(d.version) })); })} />
      <ConfirmDialog open={confirm("rollback")} onOpenChange={(o) => !o && close()} title={`Roll back ${ref.service}?`} description={`${ref.service} goes back to ${previousVersion ? shortRef(previousVersion) : "the version before"}, as a new deployment you can follow.`} confirmLabel="Roll back" pending={op.pending} error={op.error} onConfirm={() => op.run(() => rollbackAction(serverId, ref), (d) => { close(); openOutcome(deploymentToast("rollback", { deploymentId: d.id, service: ref.service, from: shortRef(version), to: shortRef(d.version) })); })} />
      <DecisionDialog kind="approve" open={confirm("approve")} onOpenChange={(o) => !o && close()} pending={op.pending} error={op.error} onDecide={(c) => op.run(() => approveAction(serverId, ref.project, deploymentId, c || undefined), done("Deployment approved"))} />
      <DecisionDialog kind="reject" open={confirm("reject")} onOpenChange={(o) => !o && close()} pending={op.pending} error={op.error} onDecide={(c) => op.run(() => rejectAction(serverId, ref.project, deploymentId, c || undefined), done("Deployment rejected"))} />
      {confirm("promote") && <PromoteDialog serverId={serverId} source={ref} version={version} targets={targets} open onOpenChange={(o) => !o && close()} />}
    </>
  );
}
