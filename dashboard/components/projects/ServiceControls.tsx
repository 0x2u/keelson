"use client";

import { EllipsisIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { deployAction, rollbackAction } from "@/app/deployment-actions";
import { serviceAction } from "@/app/service-actions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DisabledWithReason } from "@/components/GatedButton";
import { PromoteDialog, type PromoteTarget } from "@/components/environment/PromoteDialog";
import { DeployFields, initialDeploy, type DeployValue } from "@/components/projects/DeployFields";
import { useIntentDialog } from "@/components/projects/useIntentDialog";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useOpenOutcome } from "@/components/outcome-toast";
import { StepUpAction } from "@/components/unlock";
import { useOpAction } from "@/components/useOpAction";
import type { Ref, ServiceKind } from "@/contract/types";
import { shortRef } from "@/lib/format";
import { deployInputError, type ServiceAction, type ServiceActionId } from "@/lib/service-view-core";
import { isHandoff } from "@/lib/handoff-core";
import { deploymentToast, handoffToast } from "@/lib/toast-core";
import type { ActionIntent } from "@/lib/action-intent-core";


interface Props {
  serverId: string;
  service: Ref & { kind: ServiceKind; version?: string; previous_version?: string };
  actions: ServiceAction[];
  /** Versions that ran before, to offer in the deploy dialog. */
  recent: string[];
  /** The other environments of the service, with what serves in each. */
  targets: PromoteTarget[];
  intent: ActionIntent;
}

/** A disabled button says why in a tooltip the keyboard reaches. */
function DisabledGate({ action, children }: { action: ServiceAction; children: ReactNode }) {
  return action.enabled ? children : <DisabledWithReason reason={action.note ?? "Not available"}>{children}</DisabledWithReason>;
}

function DeployDialog({ serverId, service, recent, note, open, onOpenChange }: { serverId: string; service: Props["service"]; recent: string[]; note?: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [state, setState] = useState<DeployValue>(initialDeploy(service.kind));
  const [tried, setTried] = useState(false);
  const op = useOpAction();
  const openOutcome = useOpenOutcome();
  const invalid = deployInputError(state.mode, state.value);
  return (
    <Dialog open={open} onOpenChange={(next) => !op.pending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Deploy {service.service}</DialogTitle>
          <DialogDescription>
            {service.version ? `${shortRef(service.version)} serves in ${service.env} now.` : `Nothing serves in ${service.env} yet.`} Name what to put in service; it is checked healthy before traffic moves, and rolled back if it is not.
          </DialogDescription>
        </DialogHeader>
        <form
          id="deploy-form"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (invalid) return;
            op.run(
              () => deployAction(serverId, service, state.mode, state.value),
              (d) => {
                onOpenChange(false);
                openOutcome(isHandoff(d) ? handoffToast(d) : deploymentToast("deploy", { deploymentId: d.id, service: service.service, from: service.version ? shortRef(service.version) : undefined, to: shortRef(d.version) }));
              },
            );
          }}
        >
          <DeployFields id="deploy-what" kind={service.kind} label="What to deploy" state={state} onChange={setState} recent={recent} showError={tried} autoFocus />
          {note && <Notice tone="info">{note}</Notice>}
          {op.error && (
            <Notice title="Not deployed">
              {op.error}
              <StepUpAction error={op.error} />
            </Notice>
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={op.pending}>
            Cancel
          </Button>
          <Button type="submit" form="deploy-form" disabled={op.pending}>
            {op.pending ? "Deploying…" : "Deploy"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The actions of a service: start, stop, restart (the container), deploy, roll back, promote (the version). What cannot be
 * done now is disabled with the reason in a tooltip the keyboard reaches. `?deploy=1`, `?rollback=1` and `?promote=1` open the
 * dialog already, and only open it: the operator confirms.
 */
export function ServiceControls({ serverId, service, actions, recent, targets, intent }: Props) {
  const [deployOpen, setDeployOpen] = useIntentDialog(intent.deploy, "deploy");
  const [rollbackOpen, setRollbackOpen] = useIntentDialog(intent.rollback, "rollback");
  const [promoteOpen, setPromoteOpen] = useIntentDialog(intent.promote, "promote");
  const [stopOpen, setStopOpen] = useState(false);
  const [restartOpen, setRestartOpen] = useState(false);
  const op = useOpAction();
  const openOutcome = useOpenOutcome();
  const by = (id: ServiceActionId) => actions.find((a) => a.id === id);
  const deploy = by("deploy");
  // Roll back and promote first (they move the version), then the container's start, restart and stop.
  const ORDER: ServiceActionId[] = ["rollback", "promote", "start", "restart", "stop"];
  const rest = actions.filter((a) => a.id !== "deploy").sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));

  function run(action: "start" | "stop" | "restart", done: () => void) {
    op.run(
      () => serviceAction(serverId, service, action),
      () => {
        done();
        toast.success(`${service.service} ${action === "stop" ? "stopped" : action === "start" ? "started" : "restarted"}`);
      },
    );
  }

  function open(id: ServiceActionId) {
    if (id === "deploy") setDeployOpen(true);
    else if (id === "rollback") setRollbackOpen(true);
    else if (id === "promote") setPromoteOpen(true);
    else if (id === "stop") setStopOpen(true);
    else if (id === "restart") setRestartOpen(true);
    else run("start", () => {});
  }

  return (
    <>
      <div className="flex items-center gap-2" role="group" aria-label={`Actions of ${service.service}`}>
        {deploy && (
          <DisabledGate action={deploy}>
            <Button disabled={!deploy.enabled || op.pending} onClick={() => open("deploy")} data-action="deploy">
              {deploy.label}
            </Button>
          </DisabledGate>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label="More actions" data-action="more">
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            {rest.map((a, i) => (
              <div key={a.id}>
                {i > 0 && (a.id === "start" || a.id === "restart" || a.id === "stop") && (rest[i - 1].id === "rollback" || rest[i - 1].id === "promote") && <DropdownMenuSeparator />}
                <DropdownMenuItem disabled={!a.enabled || op.pending} onSelect={() => open(a.id)} data-action={a.id} className="flex-col items-start gap-0">
                  <span>{a.label}</span>
                  {!a.enabled && a.note && <span className="text-xs text-muted-foreground">{a.note}</span>}
                </DropdownMenuItem>
              </div>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {op.error && !stopOpen && !restartOpen && !rollbackOpen && (
        <div className="basis-full">
          <Notice title="Not done">
            {op.error}
            <StepUpAction error={op.error} />
          </Notice>
        </div>
      )}
      {deployOpen && <DeployDialog key="deploy" serverId={serverId} service={service} recent={recent} note={by("deploy")?.note} open={deployOpen} onOpenChange={setDeployOpen} />}
      <ConfirmDialog
        open={rollbackOpen}
        onOpenChange={setRollbackOpen}
        title={`Roll back ${service.service}?`}
        description={`${service.service} goes back from ${service.version ? shortRef(service.version) : "its current version"} to ${service.previous_version ? shortRef(service.previous_version) : "the version before"}, as a new deployment you can follow.`}
        confirmLabel="Roll back"
        pending={op.pending}
        error={op.error}
        onConfirm={() =>
          op.run(
            () => rollbackAction(serverId, service),
            (d) => {
              setRollbackOpen(false);
              openOutcome(deploymentToast("rollback", { deploymentId: d.id, service: service.service, from: service.version ? shortRef(service.version) : undefined, to: shortRef(d.version) }));
            },
          )
        }
      />
      <ConfirmDialog open={stopOpen} onOpenChange={setStopOpen} title={`Stop ${service.service}?`} description={`${service.service} stops serving in ${service.env}: its routes answer 503 until it is started. Its data is kept.`} confirmLabel="Stop" destructive pending={op.pending} error={op.error} onConfirm={() => run("stop", () => setStopOpen(false))} />
      <ConfirmDialog open={restartOpen} onOpenChange={setRestartOpen} title={`Restart ${service.service}?`} description={`${service.service} is stopped and started again in ${service.env}: it is unavailable for a few seconds.`} confirmLabel="Restart" pending={op.pending} error={op.error} onConfirm={() => run("restart", () => setRestartOpen(false))} />
      {promoteOpen && service.version && <PromoteDialog serverId={serverId} source={service} version={service.version} targets={targets} open={promoteOpen} onOpenChange={setPromoteOpen} />}
    </>
  );
}
