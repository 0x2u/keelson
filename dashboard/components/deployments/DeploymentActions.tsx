"use client";

import { CheckIcon, MoreHorizontalIcon, RotateCcwIcon, SquareIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { approveAction, cancelAction, rejectAction, retryAction, rollbackAction } from "@/app/deployment-actions";
import { PromoteDialog, type PromoteTarget } from "@/components/environment/PromoteDialog";
import { ActionError, ConfirmDialog, DisabledWithReason, useOpAction, useOpenOutcome } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { TextAreaField } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/overlay";
import type { Ref } from "@/contract/types";
import type { DeploymentAction, DeploymentActionId } from "@/lib/deployment-view-core";
import { shortRef } from "@/lib/format";
import { deploymentToast } from "@/lib/toast-core";

const ICON: Record<DeploymentActionId, ReactNode> = {
  approve: <CheckIcon />,
  reject: <XIcon />,
  cancel: <SquareIcon />,
  retry: <RotateCcwIcon />,
  rollback: <ICONS.rollback />,
  promote: <ICONS.promote />,
};

/** Approve or reject: the operator may say why; the comment stays with the approval and in the audit log. */
export function DecisionDialog({ kind, note, open, onOpenChange, pending, error, onDecide }: { kind: "approve" | "reject"; /** What happens then, when it is not that it goes out. */ note?: string; open: boolean; onOpenChange: (open: boolean) => void; pending: boolean; error: string | null; onDecide: (comment: string) => void }) {
  const [comment, setComment] = useState("");
  const approving = kind === "approve";
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            onDecide(comment.trim());
          }}
        >
          <DialogHeader
            title={approving ? "Approve this deployment?" : "Reject this deployment?"}
            description={approving ? note ?? "It goes out now: the new version is started, checked healthy, and takes traffic." : "It is cancelled and nothing changes in the environment."}
          />
          <DialogBody className="grid gap-4">
            <TextAreaField id="decision-comment" label="Comment" optional hint="Kept with the approval and in the audit log." value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} />
            <ActionError error={error} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" variant={approving ? "primary" : "danger"} loading={pending}>
              {approving ? "Approve" : "Reject"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What can be done to a deployment. One button leads the state (approve while a decision is owed, cancel while it runs,
 * roll back or retry once it is over); the rest is in the menu, each item saying why when it cannot be used.
 */
export function DeploymentActions({ serverId, deploymentId, service: ref, version, previousVersion, actions, targets }: { serverId: string; deploymentId: string; service: Ref; version: string; previousVersion?: string; actions: DeploymentAction[]; targets: PromoteTarget[] }) {
  const [open, setOpen] = useState<DeploymentActionId | null>(null);
  const op = useOpAction();
  const openOutcome = useOpenOutcome();
  const close = () => {
    setOpen(null);
    op.clear();
  };
  const done = (message: string) => () => {
    toast.success(message);
    setOpen(null);
  };

  const leading: DeploymentActionId[] = actions.some((a) => a.id === "approve") ? ["reject", "approve"] : actions.some((a) => a.id === "cancel") ? ["cancel"] : actions.some((a) => a.id === "rollback") ? ["rollback"] : ["retry"];
  const visible = leading.flatMap((id) => actions.filter((a) => a.id === id));
  const more = actions.filter((a) => !leading.includes(a.id));

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Actions on this deployment">
        {more.length > 0 && (
          <Menu>
            <MenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="More actions on this deployment">
                <MoreHorizontalIcon />
              </Button>
            </MenuTrigger>
            <MenuContent className="w-72">
              {more.map((a) => (
                <MenuItem key={a.id} disabled={!a.enabled || op.pending} onSelect={() => setOpen(a.id)} data-action={a.id} className="items-start">
                  <span className="mt-0.5">{ICON[a.id]}</span>
                  <span className="grid gap-0.5">
                    <span>{a.label}</span>
                    {!a.enabled && a.note && <span className="text-xs whitespace-normal text-faint">{a.note}</span>}
                  </span>
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        )}
        {visible.map((a) => {
          const variant = a.id === "approve" || a.id === "retry" || a.id === "rollback" ? "primary" : a.id === "cancel" ? "danger-ghost" : "secondary";
          const button = (
            <Button key={a.id} variant={variant} disabled={!a.enabled || op.pending} onClick={() => setOpen(a.id)} data-action={a.id}>
              {ICON[a.id]}
              {a.label}
            </Button>
          );
          return a.enabled ? (
            button
          ) : (
            <DisabledWithReason key={a.id} reason={a.note ?? "Not available"}>
              {button}
            </DisabledWithReason>
          );
        })}
      </div>
      <ConfirmDialog
        open={open === "cancel"}
        onOpenChange={(o) => !o && close()}
        title="Cancel this deployment?"
        description="It stops where it is. What serves now is not touched."
        confirmLabel="Cancel deployment"
        destructive
        pending={op.pending}
        error={op.error}
        onConfirm={() => op.run(() => cancelAction(serverId, ref.project, deploymentId), done("Deployment cancelled"))}
      />
      <ConfirmDialog
        open={open === "retry"}
        onOpenChange={(o) => !o && close()}
        title="Retry this deployment?"
        description={`${shortRef(version)} is deployed again as a new deployment you can follow.`}
        confirmLabel="Retry"
        pending={op.pending}
        error={op.error}
        onConfirm={() =>
          op.run(
            () => retryAction(serverId, ref.project, deploymentId),
            (d) => {
              setOpen(null);
              openOutcome(deploymentToast("deploy", { deploymentId: d.id, service: ref.service, to: shortRef(d.version) }));
            },
          )
        }
      />
      <ConfirmDialog
        open={open === "rollback"}
        onOpenChange={(o) => !o && close()}
        title={`Roll back ${ref.service}?`}
        description={`${ref.service} goes back to ${previousVersion ? shortRef(previousVersion) : "the version before"}, as a new deployment you can follow.`}
        confirmLabel="Roll back"
        pending={op.pending}
        error={op.error}
        onConfirm={() =>
          op.run(
            () => rollbackAction(serverId, ref),
            (d) => {
              setOpen(null);
              openOutcome(deploymentToast("rollback", { deploymentId: d.id, service: ref.service, from: shortRef(version), to: shortRef(d.version) }));
            },
          )
        }
      />
      <DecisionDialog kind="approve" note={actions.find((a) => a.id === "approve")?.note} open={open === "approve"} onOpenChange={(o) => !o && close()} pending={op.pending} error={op.error} onDecide={(c) => op.run(() => approveAction(serverId, ref.project, deploymentId, c || undefined), done("Deployment approved"))} />
      <DecisionDialog kind="reject" open={open === "reject"} onOpenChange={(o) => !o && close()} pending={op.pending} error={op.error} onDecide={(c) => op.run(() => rejectAction(serverId, ref.project, deploymentId, c || undefined), done("Deployment rejected"))} />
      {open === "promote" && <PromoteDialog serverId={serverId} source={ref} version={version} targets={targets} open onOpenChange={(o) => !o && close()} />}
    </>
  );
}
