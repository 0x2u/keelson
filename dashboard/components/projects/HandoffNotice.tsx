"use client";

import Link from "next/link";
import { useState } from "react";
import { cancelHandoffAction } from "@/app/deployment-actions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { useOpAction } from "@/components/useOpAction";
import type { HandoffNoticeView } from "@/lib/handoff-core";

interface Props {
  serverId: string;
  project: string;
  handoffId: string;
  notice: HandoffNoticeView;
  canDeploy: boolean;
}

/**
 * Where the build of a service that is built on another server is: building, sending the image, starting the deployment, or why
 * it was not deployed. The link goes to the one deployment there is during the build, the builder's.
 */
export function HandoffNotice({ serverId, project, handoffId, notice, canDeploy }: Props) {
  const [open, setOpen] = useState(false);
  const op = useOpAction();
  const stop = notice.cancelable && canDeploy;
  return (
    <>
      <Notice
        tone={notice.tone}
        title={notice.title}
        action={
          (notice.link || stop) && (
            <div className="flex flex-wrap items-center gap-3">
              {notice.link && (
                <Link href={notice.link.href} className="text-sm underline underline-offset-4">
                  {notice.link.label}
                </Link>
              )}
              {stop && (
                <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
                  Cancel build
                </Button>
              )}
            </div>
          )
        }
      >
        {notice.text}
      </Notice>
      {stop && (
        <ConfirmDialog
          open={open}
          onOpenChange={setOpen}
          title="Cancel this build?"
          description="The build on the builder is stopped and its image is not used. The server that runs the service is not touched: it keeps serving what it serves."
          confirmLabel="Cancel build"
          destructive
          pending={op.pending}
          error={op.error}
          onConfirm={() => op.run(() => cancelHandoffAction(serverId, project, handoffId), () => setOpen(false))}
        />
      )}
    </>
  );
}
