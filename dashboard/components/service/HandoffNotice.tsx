"use client";

import { ArrowUpRightIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { cancelHandoffAction } from "@/app/deployment-actions";
import { ConfirmDialog, GatedButton, useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Callout, Indeterminate } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import type { HandoffNoticeView } from "@/lib/handoff-core";

/**
 * Where the build of a service that is built on another server (`build.on`) is: building, sending the image, starting the
 * deployment, or why it was not deployed. The link goes to the one deployment there is during the build, the builder's.
 */
export function HandoffNotice({ serverId, project, handoffId, notice, canDeploy }: { serverId: string; project: string; handoffId: string; notice: HandoffNoticeView; canDeploy: boolean }) {
  const [open, setOpen] = useState(false);
  const op = useOpAction();
  return (
    <>
      <Callout
        tone={notice.tone}
        icon={<ICONS.build />}
        title={notice.title}
        role="status"
        actions={
          (notice.link || notice.cancelable) && (
            <>
              {notice.link && (
                <Button variant="ghost" size="sm" asChild>
                  <Link href={notice.link.href}>
                    {notice.link.label}
                    <ArrowUpRightIcon aria-hidden />
                  </Link>
                </Button>
              )}
              {notice.cancelable && (
                <GatedButton needs="deploy" canDeploy={canDeploy} variant="danger-ghost" size="sm" onClick={() => setOpen(true)}>
                  Cancel build
                </GatedButton>
              )}
            </>
          )
        }
      >
        {notice.text}
        {notice.tone === "info" && <Indeterminate className="mt-2.5 max-w-xs" label={notice.title} />}
      </Callout>
      {notice.cancelable && canDeploy && (
        <ConfirmDialog
          open={open}
          onOpenChange={setOpen}
          title="Cancel this build?"
          description="The build on the builder is stopped and its image is not used. The server that runs the service is not touched: it keeps serving what it serves."
          confirmLabel="Cancel build"
          destructive
          pending={op.pending}
          error={op.error}
          onConfirm={() =>
            op.run(
              () => cancelHandoffAction(serverId, project, handoffId),
              () => {
                setOpen(false);
                toast.success("Build cancelled");
              },
            )
          }
        />
      )}
    </>
  );
}
