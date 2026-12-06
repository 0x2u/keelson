"use client";

import { EllipsisIcon, GitBranchIcon, PlayIcon, RotateCwIcon, SquareIcon, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { recentCommitsAction } from "@/app/commit-actions";
import { deployAction, deployLatestAction, rollbackAction } from "@/app/deployment-actions";
import { serviceAction } from "@/app/service-actions";
import { PromoteDialog, type PromoteTarget } from "@/components/environment/PromoteDialog";
import { ActionError, ConfirmDialog, DisabledWithReason, toastActionError, useOpAction, useOpenOutcome } from "@/components/kit/actions";
import { DeployFields, initialDeploy, type DeployValue } from "@/components/projects/DeployFields";
import { useIntentDialog } from "@/components/service/useIntentDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/overlay";
import type { Ref, ServiceKind } from "@/contract/types";
import type { ActionIntent } from "@/lib/action-intent-core";
import { shortRef } from "@/lib/format";
import { isHandoff } from "@/lib/handoff-core";
import type { CommitsState } from "@/lib/recent-commits-core";
import { deployInputError, type LatestDeploy, type ServiceAction, type ServiceActionId } from "@/lib/service-view-core";
import { deploymentToast, handoffToast } from "@/lib/toast-core";

export type ActionService = Ref & { kind: ServiceKind; version?: string; previous_version?: string; build_on?: string; gate?: string };

type Movement = "start" | "stop" | "restart";

const DONE: Record<Movement, string> = { start: "started", stop: "stopped", restart: "restarted" };

/** The deploy dialog: what serves now, what to put in service, and what happens around it (a gate, a build elsewhere). */
function DeployDialog({ serverId, service, recent, builds, note, open, onOpenChange }: { serverId: string; service: ActionService; recent: string[]; builds: boolean; note?: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const id = useId();
  const [state, setState] = useState<DeployValue>(initialDeploy(service.kind, builds));
  const [commits, setCommits] = useState<CommitsState>({ status: "idle" });
  const asked = useRef(false);
  const preselected = useRef(false);
  // The commits of the branch are read the first time a commit is what to deploy: at once for a service that builds from its repository.
  useEffect(() => {
    if (state.mode !== "sha" || asked.current) return;
    asked.current = true;
    setCommits({ status: "loading" });
    recentCommitsAction(serverId, service.project)
      .then(setCommits)
      .catch(() => setCommits({ status: "unavailable", reason: "The commits could not be read just now: paste a commit." }));
  }, [state.mode, serverId, service.project]);
  // A service that builds from its repository deploys its latest commit unless another is chosen: one press of Deploy.
  useEffect(() => {
    if (!builds || preselected.current || commits.status !== "ready" || state.mode !== "sha" || state.value !== "" || !commits.items[0]) return;
    preselected.current = true;
    setState({ mode: "sha", value: commits.items[0].sha });
  }, [builds, commits, state.mode, state.value]);
  const [tried, setTried] = useState(false);
  const op = useOpAction();
  const openOutcome = useOpenOutcome();
  const invalid = deployInputError(state.mode, state.value);
  const what = state.value.trim();
  return (
    <Dialog open={open} onOpenChange={(next) => !op.pending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader
          title={`Deploy ${service.service} to ${service.env}`}
          description={
            <>
              {service.version ? <>{shortRef(service.version)} serves in {service.env} now.</> : <>Nothing serves in {service.env} yet.</>} Name what to put in service: it is checked healthy before traffic moves, and
              rolled back if it is not.
            </>
          }
        />
        <form
          id={`${id}-form`}
          noValidate
          className="contents"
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
          <DialogBody className="grid gap-4">
            <DeployFields id={`${id}-what`} kind={service.kind} label="What to deploy" state={state} onChange={setState} recent={recent} commits={commits} showError={tried} autoFocus={!builds} />
            {state.mode === "sha" && service.build_on && (
              <Callout tone="info" icon={<ICONS.build />} title={`Built on ${service.build_on}`}>
                The commit is built on {service.build_on}, then its image is handed to this server, which deploys it. Until the image is ready, what serves now keeps serving.
              </Callout>
            )}
            {note && (
              <Callout tone="warning" title="Manual gate">
                {note}
              </Callout>
            )}
            <ActionError error={op.error} />
          </DialogBody>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={op.pending}>
            Cancel
          </Button>
          <Button type="submit" form={`${id}-form`} variant="primary" loading={op.pending}>
            {!op.pending && <ICONS.deploy />}
            {op.pending ? "Deploying…" : what !== "" && !invalid ? `Deploy ${state.mode === "sha" ? what.slice(0, 7) : what}` : "Deploy"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A line under a menu item: what it changes, or why it cannot be used now. */
function MenuEntry({ action, icon: Icon, effect, tone, onSelect }: { action: ServiceAction; icon: LucideIcon; effect: string; tone?: "danger"; onSelect: () => void }) {
  return (
    <MenuItem disabled={!action.enabled} onSelect={onSelect} data-action={action.id} tone={action.enabled ? tone : undefined} className="items-start py-2">
      <Icon className="mt-0.5" />
      <span className="grid min-w-0 gap-0.5">
        <span className="font-medium">{action.label}</span>
        <span className="text-xs leading-4 whitespace-normal text-muted">{action.enabled ? effect : (action.note ?? "Not available")}</span>
      </span>
    </MenuItem>
  );
}

/**
 * The actions of a service: deploy (the primary), and in the menu roll back, promote, then the container's start, restart and
 * stop. What cannot be done now is disabled with its reason. `?deploy=1`, `?rollback=1` and `?promote=1` (the palette's links)
 * open the dialog already, and only open it: the operator confirms.
 */
export function ServiceActions({
  serverId,
  service,
  actions,
  recent,
  builds = false,
  targets,
  intent,
  latest,
}: {
  serverId: string;
  service: ActionService;
  actions: ServiceAction[];
  recent: string[];
  /** The service is built from its repository: its dialog starts on the latest commit. */
  builds?: boolean;
  targets: PromoteTarget[];
  intent: ActionIntent;
  /** The offer to deploy the newest commit of the project's branch, with the sentence that says why a push does not; absent when it does not apply. */
  latest?: (LatestDeploy & { note: string }) | null;
}) {
  const [deployOpen, setDeployOpen] = useIntentDialog(intent.deploy, "deploy");
  const [rollbackOpen, setRollbackOpen] = useIntentDialog(intent.rollback, "rollback");
  const [promoteOpen, setPromoteOpen] = useIntentDialog(intent.promote, "promote");
  const [confirming, setConfirming] = useState<"stop" | "restart" | "latest" | null>(null);
  const op = useOpAction();
  const start = useOpAction();
  const openOutcome = useOpenOutcome();
  const by = (id: ServiceActionId) => actions.find((a) => a.id === id);
  const deploy = by("deploy");
  const rollback = by("rollback");
  const promote = by("promote");
  const movements = (["start", "restart", "stop"] as const).map(by).filter((a): a is ServiceAction => a !== undefined);
  const from = service.version ? shortRef(service.version) : undefined;

  // Start has no dialog: its refusal is told in a toast (with Unlock for a step-up refusal).
  useEffect(() => {
    if (start.error) toastActionError(`Could not start ${service.service}`, start.error);
  }, [start.error, service.service]);

  function move(action: Movement, ctl: typeof op) {
    ctl.run(
      () => serviceAction(serverId, service, action),
      () => {
        setConfirming(null);
        toast.success(`${service.service} ${DONE[action]}`);
      },
    );
  }

  const deployButton = (
    <Button variant="primary" disabled={!deploy?.enabled} onClick={() => setDeployOpen(true)} data-action="deploy">
      <ICONS.deploy />
      Deploy
    </Button>
  );

  return (
    <>
      <div className="flex items-center gap-2" role="group" aria-label={`Actions of ${service.service}`}>
        {latest && deploy?.enabled && (
          <Button variant="secondary" onClick={() => setConfirming("latest")} data-action="deploy-latest">
            <GitBranchIcon />
            {latest.label}
          </Button>
        )}
        {deploy && (deploy.enabled ? deployButton : <DisabledWithReason reason={deploy.note ?? "Not available"}>{deployButton}</DisabledWithReason>)}
        <Menu>
          <MenuTrigger asChild>
            <Button variant="secondary" size="icon" aria-label="More actions" data-action="more" disabled={start.pending}>
              <EllipsisIcon />
            </Button>
          </MenuTrigger>
          <MenuContent className="w-72">
            {rollback && <MenuEntry action={rollback} icon={ICONS.rollback} effect={`Back to ${service.previous_version ? shortRef(service.previous_version) : "the version before"}, as a new deployment.`} onSelect={() => setRollbackOpen(true)} />}
            {promote && <MenuEntry action={promote} icon={ICONS.promote} effect={`${from ?? "What serves"} to another environment, as it is.`} onSelect={() => setPromoteOpen(true)} />}
            {movements.length > 0 && <MenuSeparator />}
            {movements.map((a) =>
              a.id === "start" ? (
                <MenuEntry key={a.id} action={a} icon={PlayIcon} effect={`Starts the container in ${service.env}.`} onSelect={() => move("start", start)} />
              ) : a.id === "restart" ? (
                <MenuEntry key={a.id} action={a} icon={RotateCwIcon} effect="Stops and starts it: a few seconds down." onSelect={() => setConfirming("restart")} />
              ) : (
                <MenuEntry key={a.id} action={a} icon={SquareIcon} tone="danger" effect="Its routes answer 503 until it is started." onSelect={() => setConfirming("stop")} />
              ),
            )}
          </MenuContent>
        </Menu>
      </div>
      {deployOpen && <DeployDialog serverId={serverId} service={service} recent={recent} builds={builds} note={deploy?.note} open={deployOpen} onOpenChange={setDeployOpen} />}
      <ConfirmDialog
        open={rollbackOpen}
        onOpenChange={(next) => {
          setRollbackOpen(next);
          if (!next) op.clear();
        }}
        title={`Roll back ${service.service}?`}
        description={`${service.service} goes back from ${from ?? "its current version"} to ${service.previous_version ? shortRef(service.previous_version) : "the version before"} in ${service.env}, as a new deployment you can follow.`}
        confirmLabel="Roll back"
        pending={op.pending}
        error={op.error}
        onConfirm={() =>
          op.run(
            () => rollbackAction(serverId, service),
            (d) => {
              setRollbackOpen(false);
              openOutcome(deploymentToast("rollback", { deploymentId: d.id, service: service.service, from, to: shortRef(d.version) }));
            },
          )
        }
      >
        {rollback?.note && rollback.enabled && (
          <Callout tone="warning" title="Manual gate">
            {rollback.note}
          </Callout>
        )}
      </ConfirmDialog>
      {latest && (
        <ConfirmDialog
          open={confirming === "latest"}
          onOpenChange={(next) => {
            if (!next) {
              setConfirming(null);
              op.clear();
            }
          }}
          title={`${latest.label}?`}
          description={`${service.service} is built from the newest commit of ${latest.branch ?? "the default branch"} on GitHub and put in service in ${service.env}: it is checked healthy before traffic moves, and rolled back if it is not.`}
          confirmLabel="Deploy"
          pending={op.pending}
          error={op.error}
          onConfirm={() =>
            op.run(
              () => deployLatestAction(serverId, service),
              (d) => {
                setConfirming(null);
                openOutcome(isHandoff(d) ? handoffToast(d) : deploymentToast("deploy", { deploymentId: d.id, service: service.service, from, to: shortRef(d.version) }));
              },
            )
          }
        >
          {deploy?.note && (
            <Callout tone="warning" title="Manual gate">
              {deploy.note}
            </Callout>
          )}
          <p className="text-[13px] leading-5 text-muted">{latest.note}</p>
        </ConfirmDialog>
      )}
      <ConfirmDialog
        open={confirming === "stop"}
        onOpenChange={(next) => {
          if (!next) {
            setConfirming(null);
            op.clear();
          }
        }}
        title={`Stop ${service.service}?`}
        description={`${service.service} stops serving in ${service.env}: its routes answer 503 until it is started. Its data is kept.`}
        confirmLabel="Stop"
        destructive
        pending={op.pending}
        error={op.error}
        onConfirm={() => move("stop", op)}
      />
      <ConfirmDialog
        open={confirming === "restart"}
        onOpenChange={(next) => {
          if (!next) {
            setConfirming(null);
            op.clear();
          }
        }}
        title={`Restart ${service.service}?`}
        description={`${service.service} is stopped and started again in ${service.env}: it is unavailable for a few seconds.`}
        confirmLabel="Restart"
        pending={op.pending}
        error={op.error}
        onConfirm={() => move("restart", op)}
      />
      {promoteOpen && service.version && <PromoteDialog serverId={serverId} source={service} version={service.version} targets={targets} open={promoteOpen} onOpenChange={setPromoteOpen} />}
    </>
  );
}
