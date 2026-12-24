"use client";

import { ScanSearchIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { setImageScanAction } from "@/app/image-scan-actions";
import { ActionError, ConfirmDialog, GatedButton, useOpAction } from "@/components/kit/actions";

/** Turns the scan on. */
export function StartImageScan({ serverId, baseHash, canDeploy }: { serverId: string; baseHash: string; canDeploy: boolean }) {
  const { pending, error, run } = useOpAction();
  return (
    <div className="grid justify-items-start gap-3">
      <GatedButton canDeploy={canDeploy} variant="primary" size="sm" loading={pending} onClick={() => run(() => setImageScanAction(serverId, baseHash, true), () => toast.success("Scanning is on", { description: "The first results come within a few minutes." }))}>
        <ScanSearchIcon />
        Scan the images
      </GatedButton>
      <ActionError error={error} />
    </div>
  );
}

/** Turns it off, after a word on what goes. */
export function StopImageScan({ serverId, baseHash, canDeploy }: { serverId: string; baseHash: string; canDeploy: boolean }) {
  const [open, setOpen] = useState(false);
  const { pending, error, run, clear } = useOpAction();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) clear();
        setOpen(next);
      }}
      trigger={
        <GatedButton canDeploy={canDeploy} variant="ghost" size="sm">
          Stop scanning
        </GatedButton>
      }
      title="Stop scanning the images?"
      description="The results and the database of vulnerabilities are deleted from the server. No service changes."
      confirmLabel="Stop scanning"
      pending={pending}
      error={error}
      onConfirm={() =>
        run(
          () => setImageScanAction(serverId, baseHash, false),
          () => {
            setOpen(false);
            toast.success("Scanning is off");
          },
        )
      }
    />
  );
}
