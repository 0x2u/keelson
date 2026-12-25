"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { approveAction, cancelAction, rejectAction } from "@/app/deployment-actions";
import { DecisionDialog } from "@/components/deployments/DeploymentActions";
import { Allowed } from "@/components/kit/access";
import { ConfirmDialog, useOpAction } from "@/components/kit/actions";
import { useEventStream, usePageVisible } from "@/components/kit/live";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TextLink } from "@/components/ui/page";
import { RelativeTime } from "@/components/ui/time";
import type { Event, StepName } from "@/contract/types";
import { stripAnsi } from "@/lib/ansi-core";
import type { Operation } from "@/lib/console-core";
import { phaseLabel } from "@/lib/service-view-core";
import { cn } from "@/lib/utils";

const EVENTS = ["event", "end", "error"] as const;
/** The steps a deployment goes through, in order; one that is not in its plan is passed over. */
const STEPS: readonly StepName[] = ["source", "build", "activate", "verify", "live"];

/** Where a deployment that runs is: its steps so far and the last line it wrote, from its own stream. */
function Progress({ operation: o }: { operation: Operation }) {
  const router = useRouter();
  const visible = usePageVisible();
  const [at, setAt] = useState<{ seen: ReadonlySet<StepName>; step?: StepName; line?: string }>({ seen: new Set() });
  useEventStream(
    `/api/servers/${encodeURIComponent(o.serverId)}/deployments/${encodeURIComponent(o.id)}/events`,
    EVENTS,
    (name, data) => {
      if (name === "end") router.refresh();
      if (name !== "event" || typeof data !== "object" || data === null || !("message" in data)) return;
      const e = data as Event;
      setAt((was) => ({ seen: e.step && !was.seen.has(e.step) ? new Set([...was.seen, e.step]) : was.seen, step: e.step ?? was.step, line: stripAnsi(e.message) }));
    },
    ["end"],
    { enabled: visible, autoReconnect: true },
  );
  const current = at.step ? STEPS.indexOf(at.step) : -1;
  return (
    <>
      <div className="flex gap-1" role="img" aria-label={at.step ? `At: ${phaseLabel(at.step)}` : "Starting"}>
        {STEPS.map((s, i) => (
          <span key={s} title={phaseLabel(s)} className={cn("h-1.5 flex-1", i < current ? (at.seen.has(s) ? "bg-info" : "bg-info/35") : i === current ? "skeleton rounded-none! bg-info/60" : "bg-raised-strong")} />
        ))}
      </div>
      <p className="truncate text-xs text-muted" title={at.line}>
        <span className="font-medium text-fg">{at.step ? phaseLabel(at.step) : "Starting"}</span>
        {at.line && <span className="ml-2">{at.line}</span>}
      </p>
    </>
  );
}

/** What is under way on the unit that is picked: how far it is, and what can still be decided about it. */
export function OperationNow({ operation: o, canDeploy }: { operation: Operation; canDeploy: boolean }) {
  const [open, setOpen] = useState<"approve" | "reject" | "cancel" | null>(null);
  const op = useOpAction();
  const close = () => {
    setOpen(null);
    op.clear();
  };
  const done = (message: string) => () => {
    setOpen(null);
    toast.success(message);
  };
  const waiting = o.waitingFor === "approval";
  return (
    <section aria-label="Under way" className="grid gap-2.5 border-b bg-info-soft/50 px-4 py-3" data-testid="operation-now">
      <div className="flex items-center gap-3">
        <StatusBadge view={o.view} />
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">{o.from && o.version ? `${o.from} to ${o.version}` : o.version}</span>
        <span className="shrink-0 text-xs text-muted">
          <RelativeTime at={o.startedAt} />
          {o.actor && `, ${o.actor}`}
        </span>
      </div>
      {o.kind === "deployment" && !o.waitingFor && <Progress operation={o} />}
      <div className="flex items-center gap-2">
        {o.kind === "deployment" && canDeploy && (
          <Allowed role="deploy">
            {waiting && (
              <Button size="xs" variant="primary" onClick={() => setOpen("approve")}>
                Approve
              </Button>
            )}
            {waiting ? (
              <Button size="xs" onClick={() => setOpen("reject")}>
                Reject
              </Button>
            ) : (
              <Button size="xs" onClick={() => setOpen("cancel")}>
                Cancel
              </Button>
            )}
          </Allowed>
        )}
        <TextLink href={o.href} className="ml-auto text-xs">
          {o.kind === "deployment" ? "Steps and log" : "Output"}
        </TextLink>
      </div>
      <ConfirmDialog
        open={open === "cancel"}
        onOpenChange={(next) => !next && close()}
        title="Cancel this deployment?"
        description="It stops where it is. What serves now is not touched."
        confirmLabel="Cancel deployment"
        destructive
        pending={op.pending}
        error={op.error}
        onConfirm={() => op.run(() => cancelAction(o.serverId, o.ref.project, o.id), done("Deployment cancelled"))}
      />
      <DecisionDialog kind="approve" open={open === "approve"} onOpenChange={(next) => !next && close()} pending={op.pending} error={op.error} onDecide={(c) => op.run(() => approveAction(o.serverId, o.ref.project, o.id, c || undefined), done("Deployment approved"))} />
      <DecisionDialog kind="reject" open={open === "reject"} onOpenChange={(next) => !next && close()} pending={op.pending} error={op.error} onDecide={(c) => op.run(() => rejectAction(o.serverId, o.ref.project, o.id, c || undefined), done("Deployment rejected"))} />
    </section>
  );
}
