"use client";

import { toast } from "sonner";
import { makeNetworkPrivateAction } from "@/app/project-config-actions";
import { ActionError, GatedButton, useOpAction } from "@/components/kit/actions";

/** Gives the project a network of its own. Nothing restarts: each service moves there at its next deployment. */
export function PrivateNetworkButton({ serverId, project, canDeploy }: { serverId: string; project: string; canDeploy: boolean }) {
  const op = useOpAction();
  const run = () => op.run(() => makeNetworkPrivateAction(serverId, project), () => toast.success("The project has its own network: each service moves to it at its next deployment"));
  return (
    <div className="mt-1 grid justify-items-start gap-2">
      <GatedButton canDeploy={canDeploy} size="sm" loading={op.pending} onClick={run}>
        Give it its own network
      </GatedButton>
      <ActionError error={op.error} />
    </div>
  );
}
