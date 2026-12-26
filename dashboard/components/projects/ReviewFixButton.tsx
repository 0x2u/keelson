"use client";

import { toast } from "sonner";
import { applyReviewFixAction } from "@/app/project-config-actions";
import { ActionError, GatedButton, useOpAction } from "@/components/kit/actions";
import { reviewFix } from "@/lib/review-fix-core";

/** Applies the advice of the review to the project's file. Nothing restarts: it counts from the next deployment. */
export function ReviewFixButton({ serverId, project, rule, service, canDeploy }: { serverId: string; project: string; rule: string; service?: string; canDeploy: boolean }) {
  const op = useOpAction();
  const fix = reviewFix(rule);
  if (!fix) return null;
  return (
    <div className="mt-1 grid justify-items-start gap-2">
      <GatedButton canDeploy={canDeploy} size="sm" loading={op.pending} onClick={() => op.run(() => applyReviewFixAction(serverId, project, rule, service), () => toast.success(fix.done))}>
        {fix.button}
      </GatedButton>
      <ActionError error={op.error} />
    </div>
  );
}
