"use client";

import { toast } from "sonner";
import { setThresholdsAction } from "@/app/notifications-actions";
import { ActionError, GatedButton, useOpAction } from "@/components/kit/actions";
import { Callout } from "@/components/ui/feedback";
import { eventLabel } from "@/lib/notifications-core";

/** The alerts that came after a server's list was chosen by hand, or were left out of it, with the button that adds them. */
export function MissingAlerts({ serverId, hash, events, missing, writable }: { serverId: string; hash: string; events: readonly string[]; missing: readonly string[]; writable: boolean }) {
  const op = useOpAction();
  if (missing.length === 0) return null;
  const add = () => op.run(() => setThresholdsAction({ serverId, events: [...events, ...missing], baseHash: hash }), () => toast.success(missing.length === 1 ? "Alert turned on" : `${missing.length} alerts turned on`));
  return (
    <Callout
      tone="info"
      title={missing.length === 1 ? "1 recommended alert is off" : `${missing.length} recommended alerts are off`}
      actions={
        <GatedButton canDeploy={writable} size="sm" loading={op.pending} onClick={add}>
          {missing.length === 1 ? "Turn it on" : "Turn them on"}
        </GatedButton>
      }
    >
      <p>{missing.map(eventLabel).join(" · ")}</p>
      <ActionError error={op.error} />
    </Callout>
  );
}
