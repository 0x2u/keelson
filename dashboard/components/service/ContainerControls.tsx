"use client";

import { EllipsisIcon, PlayIcon, RotateCwIcon, SquareIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { serviceAction } from "@/app/service-actions";
import { useCan } from "@/components/kit/access";
import { ActionError, ConfirmDialog, DisabledWithReason, toastActionError, useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { ICONS } from "@/components/ui/icons";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/overlay";
import type { ServiceView } from "@/contract/types";
import { serviceActions, type ServiceAction } from "@/lib/service-view-core";

const ICON = { start: PlayIcon, stop: SquareIcon, restart: RotateCwIcon } as const;
const DONE = { start: "started", stop: "stopped", restart: "restarted" } as const;
type Movement = keyof typeof ICON;

/**
 * What a service's container can do now: start when it is stopped, restart and stop otherwise, each with its reason when it is
 * off (a read-only server says so). `act` starts at once and asks before the two others, in the dialogs to render.
 */
function useContainerMoves(serverId: string, service: ServiceView, canDeploy: boolean) {
  const [confirming, setConfirming] = useState<Movement | null>(null);
  const op = useOpAction();
  const offered: string[] = service.state === "stopped" ? ["start"] : ["restart", "stop"];
  const allowed = useCan("deploy");
  const moves = (allowed ? serviceActions(service, { canDeploy, otherEnvironments: [] }) : [])
    .filter((a): a is ServiceAction & { id: Movement } => offered.includes(a.id))
    .sort((a, b) => offered.indexOf(a.id) - offered.indexOf(b.id));

  function run(action: Movement) {
    op.run(
      () => serviceAction(serverId, service, action),
      () => {
        setConfirming(null);
        toast.success(`${service.service} ${DONE[action]}`);
      },
    );
  }

  function close(next: boolean) {
    if (next) return;
    setConfirming(null);
    op.clear();
  }

  const dialogs = (
    <>
      <ConfirmDialog
        open={confirming === "stop"}
        onOpenChange={close}
        title={`Stop ${service.service}?`}
        description={`${service.service} stops serving in ${service.env}: its routes answer 503 until it is started. Its data is kept.`}
        confirmLabel="Stop"
        destructive
        pending={op.pending}
        error={op.error}
        onConfirm={() => run("stop")}
      />
      <ConfirmDialog
        open={confirming === "restart"}
        onOpenChange={close}
        title={`Restart ${service.service}?`}
        description={`${service.service} is stopped and started again in ${service.env}: it is unavailable for a few seconds.`}
        confirmLabel="Restart"
        pending={op.pending}
        error={op.error}
        onConfirm={() => run("restart")}
      />
    </>
  );
  return { moves, act: (id: Movement) => (id === "start" ? run("start") : setConfirming(id)), dialogs, pending: op.pending, error: confirming === null ? op.error : null };
}

/** Start, restart and stop of a service's container, as buttons: nothing but whether it runs changes. */
export function ContainerControls({ serverId, service, canDeploy, size }: { serverId: string; service: ServiceView; canDeploy: boolean; size?: "sm" }) {
  const { moves, act, dialogs, pending, error } = useContainerMoves(serverId, service, canDeploy);
  if (moves.length === 0) return null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Container of ${service.service}`}>
        {moves.map((a) => {
          const Icon = ICON[a.id];
          const button = (
            <Button size={size} variant={a.id === "stop" ? "danger-ghost" : "secondary"} disabled={!a.enabled} loading={pending && a.id === "start"} onClick={() => act(a.id)} data-action={a.id}>
              <Icon /> {a.label}
            </Button>
          );
          return a.enabled ? (
            <span key={a.id}>{button}</span>
          ) : (
            <DisabledWithReason key={a.id} reason={a.note ?? "Not available"}>
              {button}
            </DisabledWithReason>
          );
        })}
      </div>
      <ActionError error={error} className="flex basis-full flex-wrap items-center justify-end gap-3" />
      {dialogs}
    </>
  );
}

/** The same in a list, for a row of its own: the log one click away, the readings and the movements in a menu. */
export function ContainerMenu({ serverId, service, canDeploy, logsHref, metricsHref }: { serverId: string; service: ServiceView; canDeploy: boolean; logsHref: string; metricsHref: string }) {
  const { moves, act, dialogs, pending, error } = useContainerMoves(serverId, service, canDeploy);
  const name = `${service.service} in ${service.env}`;
  useEffect(() => {
    if (error) toastActionError(`Could not start ${service.service}`, error);
  }, [error, service.service]);
  return (
    <>
      <Button asChild variant="ghost" size="xs">
        <Link href={logsHref} aria-label={`Logs of ${name}`}>
          <ICONS.logs />
          <span className="max-sm:sr-only">Logs</span>
        </Link>
      </Button>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={`Container of ${name}`} disabled={pending}>
            <EllipsisIcon />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <MenuItem asChild>
            <Link href={metricsHref}>
              <ICONS.activity /> Metrics
            </Link>
          </MenuItem>
          {moves.length > 0 && <MenuSeparator />}
          {moves.map((a) => {
            const Icon = ICON[a.id];
            return (
              <MenuItem key={a.id} disabled={!a.enabled} tone={a.id === "stop" ? "danger" : undefined} onSelect={() => act(a.id)} data-action={a.id} className="items-start">
                <Icon className="mt-0.5" />
                <span className="grid">
                  {a.label}
                  {!a.enabled && a.note && <span className="text-xs text-muted">{a.note}</span>}
                </span>
              </MenuItem>
            );
          })}
        </MenuContent>
      </Menu>
      {dialogs}
    </>
  );
}
