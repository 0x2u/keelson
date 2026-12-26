"use client";

import { EllipsisIcon, GitBranchIcon, PlayIcon, RotateCwIcon, SquareIcon, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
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
              {service.kind === "job" ? (
                <>{service.version ? <>It runs {shortRef(service.version)} now.</> : <>Its code is not built yet.</>} Choose what to build: the next runs start it. A build that fails changes nothing.</>
              ) : (
                <>
                  {service.version ? <>{shortRef(service.version)} serves in {service.env} now.</> : <>Nothing serves in {service.env} yet.</>} Name what to put in service: it is checked healthy before traffic moves, and
                  rolled back if it is not.
                </>
              )}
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

/** One thing that can be done to a service now: its name, what it changes, or why it cannot be used. */
export interface Control {
  id: ServiceActionId | "latest";
  label: string;
  icon: LucideIcon;
  /** What it changes, in a line. */
  effect: string;
  enabled: boolean;
  /** Why it is off, or what to know before using it. */
  note?: string;
  tone?: "danger";
  /** Opens the dialog that asks; Start alone starts at once. */
  press: () => void;
}

export interface ServiceControlsProps {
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
}

/** A line under a menu item: what it changes, or why it cannot be used now. */
function MenuEntry({ control: c }: { control: Control }) {
  return (
    <MenuItem disabled={!c.enabled} onSelect={c.press} data-action={c.id} tone={c.enabled ? c.tone : undefined} className="items-start py-2">
      <c.icon className="mt-0.5" />
      <span className="grid min-w-0 gap-0.5">
        <span className="font-medium">{c.label}</span>
        <span className="text-xs leading-4 whitespace-normal text-muted">{c.enabled ? c.effect : (c.note ?? "Not available")}</span>
      </span>
    </MenuItem>
  );
}

const MOVEMENTS: Partial<Record<Control["id"], true>> = { start: true, restart: true, stop: true };

/**
 * The actions of a service: deploy (the primary), and in the menu roll back, promote, then the container's start, restart and
 * stop. What cannot be done now is disabled with its reason.
 */
export function ServiceActions(props: ServiceControlsProps) {
  const { controls, dialogs, pending } = useServiceControls(props);
  const latest = controls.find((c) => c.id === "latest");
  const deploy = controls.find((c) => c.id === "deploy");
  const more = controls.filter((c) => c.id !== "latest" && c.id !== "deploy");
  const movements = more.filter((c) => MOVEMENTS[c.id]);

  const deployButton = (
    <Button variant="primary" disabled={!deploy?.enabled} onClick={deploy?.press} data-action="deploy">
      <ICONS.deploy />
      Deploy
    </Button>
  );

  return (
    <>
      <div className="flex items-center gap-2" role="group" aria-label={`Actions of ${props.service.service}`}>
        {latest && (
          <Button variant="secondary" onClick={latest.press} data-action="deploy-latest">
            <GitBranchIcon />
            {latest.label}
          </Button>
        )}
        {deploy && (deploy.enabled ? deployButton : <DisabledWithReason reason={deploy.note ?? "Not available"}>{deployButton}</DisabledWithReason>)}
        <Menu>
          <MenuTrigger asChild>
            <Button variant="secondary" size="icon" aria-label="More actions" data-action="more" disabled={pending}>
              <EllipsisIcon />
            </Button>
          </MenuTrigger>
          <MenuContent className="w-72">
            {more.filter((c) => !MOVEMENTS[c.id]).map((c) => (
              <MenuEntry key={c.id} control={c} />
            ))}
            {movements.length > 0 && <MenuSeparator />}
            {movements.map((c) => (
              <MenuEntry key={c.id} control={c} />
            ))}
          </MenuContent>
        </Menu>
      </div>
      {dialogs}
    </>
  );
}

/**
 * What can be done to a service now, each with what it changes or why it is off, and the dialogs they open (to render once).
 * The menu of a service's page and the keys of the console are drawn from it, so they cannot differ. `?deploy=1`,
 * `?rollback=1`, `?promote=1`, `?restart=1` and `?stop=1` (the palette's links) open the dialog already, and only open it: the
 * operator confirms.
 */
export function useServiceControls({ serverId, service, actions, recent, builds = false, targets, intent, latest }: ServiceControlsProps): { controls: Control[]; dialogs: ReactNode; pending: boolean } {
  const [deployOpen, setDeployOpen] = useIntentDialog(intent.deploy, "deploy");
  const [rollbackOpen, setRollbackOpen] = useIntentDialog(intent.rollback, "rollback");
  const [promoteOpen, setPromoteOpen] = useIntentDialog(intent.promote, "promote");
  const [restartOpen, setRestartOpen] = useIntentDialog(intent.restart, "restart");
  const [stopOpen, setStopOpen] = useIntentDialog(intent.stop, "stop");
  const [latestOpen, setLatestOpen] = useState(false);
  const op = useOpAction();
  const start = useOpAction();
  const openOutcome = useOpenOutcome();
  const by = (id: ServiceActionId) => actions.find((a) => a.id === id);
  const deploy = by("deploy");
  const rollback = by("rollback");
  const from = service.version ? shortRef(service.version) : undefined;

  // Start has no dialog: its refusal is told in a toast (with Unlock for a step-up refusal).
  useEffect(() => {
    if (start.error) toastActionError(`Could not start ${service.service}`, start.error);
  }, [start.error, service.service]);

  function move(action: Movement, ctl: typeof op) {
    ctl.run(
      () => serviceAction(serverId, service, action),
      () => {
        if (action === "restart") setRestartOpen(false);
        if (action === "stop") setStopOpen(false);
        toast.success(`${service.service} ${DONE[action]}`);
      },
    );
  }

  const close = (set: (open: boolean) => void) => (next: boolean) => {
    if (next) return;
    set(false);
    op.clear();
  };

  const LOOK: Record<ServiceActionId, Pick<Control, "icon" | "effect" | "tone" | "press">> = {
    deploy: { icon: ICONS.deploy, effect: service.kind === "job" ? "Builds a commit: the next runs start it." : builds ? "A commit or a version, checked before it serves." : "A version, checked before it serves.", press: () => setDeployOpen(true) },
    rollback: { icon: ICONS.rollback, effect: `Back to ${service.previous_version ? shortRef(service.previous_version) : "the version before"}, as a new deployment.`, press: () => setRollbackOpen(true) },
    promote: { icon: ICONS.promote, effect: `${from ?? (service.kind === "job" ? "What it runs" : "What serves")} to another environment, as it is.`, press: () => setPromoteOpen(true) },
    start: { icon: PlayIcon, effect: `Starts the container in ${service.env}.`, press: () => move("start", start) },
    restart: { icon: RotateCwIcon, effect: "Stops and starts it: a few seconds down.", press: () => setRestartOpen(true) },
    stop: { icon: SquareIcon, effect: "Its routes answer 503 until it is started.", tone: "danger", press: () => setStopOpen(true) },
  };
  const controls: Control[] = [
    ...(latest && deploy?.enabled ? [{ id: "latest" as const, label: latest.label, icon: GitBranchIcon, effect: service.kind === "job" ? "Builds the newest commit: the next runs start it." : "Builds the newest commit and puts it in service.", enabled: true, press: () => setLatestOpen(true) }] : []),
    ...(["deploy", "rollback", "promote", "start", "restart", "stop"] as const).flatMap((id) => {
      const a = by(id);
      return a ? [{ id, label: a.label, enabled: a.enabled, ...(a.note ? { note: a.note } : {}), ...LOOK[id] }] : [];
    }),
  ];

  const dialogs = (
    <>
      {deployOpen && <DeployDialog serverId={serverId} service={service} recent={recent} builds={builds} note={deploy?.note} open={deployOpen} onOpenChange={setDeployOpen} />}
      <ConfirmDialog
        open={rollbackOpen}
        onOpenChange={close(setRollbackOpen)}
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
          open={latestOpen}
          onOpenChange={close(setLatestOpen)}
          title={`${latest.label}?`}
          description={`${service.service} is built from the newest commit of ${latest.branch ?? "the default branch"} on GitHub${service.kind === "job" ? `: its next runs in ${service.env} start it. A build that fails changes nothing.` : ` and put in service in ${service.env}: it is checked healthy before traffic moves, and rolled back if it is not.`}`}
          confirmLabel="Deploy"
          pending={op.pending}
          error={op.error}
          onConfirm={() =>
            op.run(
              () => deployLatestAction(serverId, service),
              (d) => {
                setLatestOpen(false);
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
        open={stopOpen}
        onOpenChange={close(setStopOpen)}
        title={`Stop ${service.service}?`}
        description={`${service.service} stops serving in ${service.env}: its routes answer 503 until it is started. Its data is kept.`}
        confirmLabel="Stop"
        destructive
        pending={op.pending}
        error={op.error}
        onConfirm={() => move("stop", op)}
      />
      <ConfirmDialog
        open={restartOpen}
        onOpenChange={close(setRestartOpen)}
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

  return { controls, dialogs, pending: start.pending };
}
