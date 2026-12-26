"use client";

import { useState } from "react";
import { toast } from "sonner";
import { cleanUpDiskAction } from "@/app/system-actions";
import { ConfirmDialog, GatedButton, useOpAction } from "@/components/kit/actions";
import { cleanupDone, type CleanupView } from "@/lib/cleanup-core";
import { formatBytes } from "@/lib/format";

/** "Clean up": what goes and how much it frees, then one confirmation. */
export function CleanUp({ serverId, canDeploy, view }: { serverId: string; canDeploy: boolean; view: CleanupView }) {
  const [open, setOpen] = useState(false);
  const { pending, error, run, clear } = useOpAction();
  const show = (next: boolean) => {
    clear();
    setOpen(next);
  };
  return (
    <>
      <GatedButton canDeploy={canDeploy} size="sm" onClick={() => show(true)}>
        Clean up
      </GatedButton>
      <ConfirmDialog
        open={open}
        onOpenChange={show}
        title="Clean up the disk"
        description={`Frees at least ${formatBytes(view.bytes)}. Volumes, and images Keelson did not build, are not touched.`}
        confirmLabel="Clean up"
        destructive
        pending={pending}
        error={error}
        onConfirm={() =>
          run(
            () => cleanUpDiskAction(serverId, view.request),
            (result) => {
              setOpen(false);
              if (result.error) toast.warning(cleanupDone(result), { description: result.error });
              else toast.success(cleanupDone(result));
            },
          )
        }
      >
        <ul className="list-disc space-y-1 pl-4 text-[13px] text-muted">
          {view.goes.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </ConfirmDialog>
    </>
  );
}
