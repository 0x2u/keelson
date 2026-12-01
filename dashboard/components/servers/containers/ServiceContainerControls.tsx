"use client";

import { PlayIcon, RotateCcwIcon, SquareIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { serviceAction } from "@/app/service-actions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DisabledWithReason } from "@/components/GatedButton";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { StepUpAction } from "@/components/unlock";
import { useOpAction } from "@/components/useOpAction";
import type { ServiceView } from "@/contract/types";
import { serviceActions } from "@/lib/service-view-core";

const ICON = { start: PlayIcon, stop: SquareIcon, restart: RotateCcwIcon } as const;
const DONE = { start: "started", stop: "stopped", restart: "restarted" } as const;
type Movement = keyof typeof ICON;

/**
 * Start, stop and restart of the service's container: what the file declares moves between running and stopped, nothing else
 * changes. What cannot be done now is disabled with the reason in a tooltip the keyboard reaches.
 */
export function ServiceContainerControls({ serverId, service, canDeploy }: { serverId: string; service: ServiceView; canDeploy: boolean }) {
  const [confirming, setConfirming] = useState<Movement | null>(null);
  const op = useOpAction();
  const actions = serviceActions(service, { canDeploy, otherEnvironments: [] }).filter((a): a is typeof a & { id: Movement } => a.id === "start" || a.id === "stop" || a.id === "restart");

  function run(action: Movement) {
    op.run(
      () => serviceAction(serverId, service, action),
      () => {
        setConfirming(null);
        toast.success(`${service.service} ${DONE[action]}`);
      },
    );
  }

  if (actions.length === 0) return null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Container of ${service.service}`}>
        {actions.map((a) => {
          const Icon = ICON[a.id];
          const button = (
            <Button variant="outline" disabled={!a.enabled || op.pending} onClick={() => (a.id === "start" ? run("start") : setConfirming(a.id))} data-action={a.id}>
              <Icon /> {a.label}
            </Button>
          );
          return a.enabled ? <span key={a.id}>{button}</span> : (
            <DisabledWithReason key={a.id} reason={a.note ?? "Not available"}>
              {button}
            </DisabledWithReason>
          );
        })}
      </div>
      {op.error && confirming === null && (
        <div className="mt-3">
          <Notice title="Not done">
            {op.error}
            <StepUpAction error={op.error} />
          </Notice>
        </div>
      )}
      <ConfirmDialog
        open={confirming === "stop"}
        onOpenChange={(open) => !open && setConfirming(null)}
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
        onOpenChange={(open) => !open && setConfirming(null)}
        title={`Restart ${service.service}?`}
        description={`${service.service} is stopped and started again in ${service.env}: it is unavailable for a few seconds.`}
        confirmLabel="Restart"
        pending={op.pending}
        error={op.error}
        onConfirm={() => run("restart")}
      />
    </>
  );
}
