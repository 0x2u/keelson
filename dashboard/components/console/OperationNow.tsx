"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { approveAction, cancelAction, cancelHandoffAction, rejectAction } from "@/app/deployment-actions";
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
import { versionText } from "@/lib/image-ref-core";
import { phaseLabel } from "@/lib/service-view-core";
import { cn } from "@/lib/utils";

const EVENTS = ["event", "end", "error"] as const;
/** The steps a deployment goes through, in order; one that is not in its plan is passed over. */
const STEPS: readonly StepName[] = ["source", "build", "activate", "verify", "live"];

const eventsUrl = (log: { serverId: string; id: string }): string => `/api/servers/${encodeURIComponent(log.serverId)}/deployments/${encodeURIComponent(log.id)}/events`;

/** Where a change built on another server is, of the three things it takes. */
function Carried({ elsewhere, serverName }: { elsewhere: NonNullable<Operation["elsewhere"]>; serverName: string }) {
  const at = { waiting: -1, building: 0, transferring: 1, deploying: 2 }[elsewhere.phase];
  return (
    <ol className="grid grid-cols-3 gap-1 text-xs">
      {[`Build on ${elsewhere.builder}`, "Send the image", `Roll out on ${serverName}`].map((label, i) => (
        <li key={label} aria-current={i === at ? "step" : undefined} className={cn("grid gap-1", i === at ? "font-medium text-fg" : "text-muted")}>
          <span className={cn("h-1.5", i < at ? "bg-info" : i === at ? "skeleton rounded-none! bg-info/60" : "bg-raised-strong")} />
          <span className="narrow truncate">{label}</span>
        </li>
      ))}
    </ol>
  );
}

/** How many of its last lines say why it failed, more often than not. */
const TAIL = 8;

/** The end of the log of a deployment that is over. */
export function LogTail({ log }: { log: { serverId: string; id: string } }) {
  const last = useRef<string[]>([]);
  const [lines, setLines] = useState<string[] | null>(null);
  const { status } = useEventStream(
    eventsUrl(log),
    EVENTS,
    (name, data) => {
      if (name === "end") setLines(last.current);
      if (name !== "event" || typeof data !== "object" || data === null || !("message" in data)) return;
      last.current = [...last.current, ...stripAnsi((data as Event).message).split("\n")].filter((l) => l.trim() !== "").slice(-TAIL);
    },
    ["end"],
  );
  if (lines === null) return status === "disconnected" ? null : <div className="h-24 bg-term" aria-busy />;
  if (lines.length === 0) return null;
  return (
    <pre tabIndex={0} aria-label="The end of its log" className="max-h-40 overflow-auto bg-term px-3 py-2 font-mono text-[11.5px] leading-[18px] whitespace-pre-wrap text-term-fg [overflow-wrap:anywhere]">
      {lines.join("\n")}
    </pre>
  );
}

/** Where a deployment that runs is: its steps so far and the last line it wrote, from its own stream. */
function Progress({ operation: o, log }: { operation: Operation; log: { serverId: string; id: string } }) {
  const router = useRouter();
  const visible = usePageVisible();
  const [at, setAt] = useState<{ seen: ReadonlySet<StepName>; step?: StepName; line?: string }>({ seen: new Set() });
  useEventStream(
    eventsUrl(log),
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
      {!o.elsewhere && (
        <div className="flex gap-1" role="img" aria-label={at.step ? `At: ${phaseLabel(at.step)}` : "Starting"}>
          {STEPS.map((s, i) => (
            <span key={s} title={phaseLabel(s)} className={cn("h-1.5 flex-1", i < current ? (at.seen.has(s) ? "bg-info" : "bg-info/35") : i === current ? "skeleton rounded-none! bg-info/60" : "bg-raised-strong")} />
          ))}
        </div>
      )}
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
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">{o.version && (o.from ? `${versionText(o.from)} to ${versionText(o.version)}` : versionText(o.version))}</span>
        <span className="shrink-0 text-xs text-muted">
          <RelativeTime at={o.startedAt} />
          {o.by && `, by ${o.by}`}
        </span>
      </div>
      {o.title && <p className="-mt-1 truncate text-[13px]" title={o.title}>{o.title}</p>}
      {o.elsewhere && <Carried elsewhere={o.elsewhere} serverName={o.serverName} />}
      {o.log && !o.waitingFor && (!o.elsewhere || o.elsewhere.phase === "building") && <Progress key={o.log.id} operation={o} log={o.log} />}
      {o.next && (
        <p className="truncate text-xs text-muted">
          Next:{" "}
          <Link href={o.next.href} className="font-medium text-fg hover:underline hover:underline-offset-4">
            {o.next.version}
            {o.next.title && ` ${o.next.title}`}
          </Link>
        </p>
      )}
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
        onConfirm={() => op.run<unknown>(() => (o.elsewhere ? cancelHandoffAction(o.serverId, o.ref.project, o.elsewhere.id) : cancelAction(o.serverId, o.ref.project, o.id)), done("Deployment cancelled"))}
      />
      <DecisionDialog kind="approve" open={open === "approve"} onOpenChange={(next) => !next && close()} pending={op.pending} error={op.error} onDecide={(c) => op.run(() => approveAction(o.serverId, o.ref.project, o.id, c || undefined), done("Deployment approved"))} />
      <DecisionDialog kind="reject" open={open === "reject"} onOpenChange={(next) => !next && close()} pending={op.pending} error={op.error} onDecide={(c) => op.run(() => rejectAction(o.serverId, o.ref.project, o.id, c || undefined), done("Deployment rejected"))} />
    </section>
  );
}
