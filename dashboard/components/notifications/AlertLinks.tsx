"use client";

import { toast } from "sonner";
import { setAlertLinksAction } from "@/app/notifications-actions";
import { ActionError, GatedButton, useOpAction } from "@/components/kit/actions";

/**
 * Whether the messages of a server link to the page of what they are about. Off until somebody says so: the file of the server
 * names the dashboard, and this one only knows its own address when it was told.
 */
export function AlertLinks({ serverId, hash, current, own, writable }: { serverId: string; hash: string; current: string | null; own: string | null; writable: boolean }) {
  const op = useOpAction();
  const set = (on: boolean) => op.run(() => setAlertLinksAction({ serverId, on, baseHash: hash }), () => toast.success(on ? "Messages now open the page they are about" : "Messages link nowhere"));
  const here = current !== null && current.replace(/\/+$/, "") === own;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
        <p className="min-w-0 flex-1 basis-64 text-muted">
          {here
            ? "Each message links to the page of what it is about."
            : current !== null
              ? `Messages link to ${current}, which is not the address of this dashboard.`
              : own === null
                ? "Messages link nowhere: this dashboard does not know its own address (KEELSON_PUBLIC_URL)."
                : "Messages link nowhere. With links, an alert opens the deployment or the service it is about."}
        </p>
        {own !== null && !here && (
          <GatedButton canDeploy={writable} size="sm" loading={op.pending} onClick={() => set(true)}>
            {current === null ? "Add links" : "Link here"}
          </GatedButton>
        )}
        {here && (
          <GatedButton canDeploy={writable} size="sm" variant="ghost" loading={op.pending} onClick={() => set(false)}>
            Remove the links
          </GatedButton>
        )}
      </div>
      <ActionError error={op.error} />
    </div>
  );
}
