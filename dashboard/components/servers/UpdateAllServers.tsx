"use client";

import { ArrowUpCircleIcon, CircleCheckIcon, CircleIcon, CircleSlashIcon, LoaderCircleIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { startAgentUpdateAction } from "@/app/agent-update-actions";
import { ConfirmDialog, StepUpAction } from "@/components/kit/actions";
import { followServer } from "@/components/servers/useAgentUpdateRun";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import { runBatch, type BatchRow, type BatchStatus, type FleetPlan } from "@/lib/agent-update-core";
import { isStepUpError } from "@/lib/gate-core";
import { serverHref } from "@/lib/nav-core";
import { cn } from "@/lib/utils";

const ICON: Record<BatchStatus, typeof CircleIcon> = {
  queued: CircleIcon,
  updating: LoaderCircleIcon,
  done: CircleCheckIcon,
  skipped: CircleSlashIcon,
  failed: TriangleAlertIcon,
  rolled_back: TriangleAlertIcon,
  not_started: CircleIcon,
};

/**
 * The servers that are behind the agent this dashboard carries: updates the ones that can do it with one click, one after the
 * other (never in parallel: a server that does not come back stops the run, and the others still serve), and lists the ones that
 * need the long way once. A busy server is skipped with what keeps it busy; its own Update page can force it.
 */
export function UpdateAllServers({ plan, target }: { plan: FleetPlan; target: string }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<readonly BatchRow[] | null>(null);
  const [running, setRunning] = useState(false);
  const count = plan.oneClick.length;

  function confirm() {
    setOpen(false);
    setRunning(true);
    void runBatch(plan.oneClick, {
      start: (id) => startAgentUpdateAction(id),
      follow: (id, run, onView) => followServer(id, run, onView),
      onChange: setRows,
    })
      .then(setRows)
      .finally(() => setRunning(false));
  }

  // Nothing is behind and nothing ran: the page renders this always, so that the results of a run stay on screen when the
  // servers it updated stop being behind.
  if (rows === null && count === 0 && plan.legacy.length === 0) return null;

  return (
    <div className="mb-6 grid gap-3" data-testid="update-all">
      {!running && (count > 0 || plan.legacy.length > 0) ? (
        <Callout
          tone="info"
          icon={<ArrowUpCircleIcon />}
          title={count === 0 ? undefined : `${count} ${count === 1 ? "server is" : "servers are"} behind ${target}`}
          actions={
            count > 0 ? (
              <ConfirmDialog
                open={open}
                onOpenChange={setOpen}
                trigger={
                  <Button type="button" variant="primary" size="sm" data-testid="update-all-button">
                    <ArrowUpCircleIcon />
                    Update {count} {count === 1 ? "server" : "servers"}
                  </Button>
                }
                title={`Update ${count} ${count === 1 ? "server" : "servers"} to ${target}?`}
                description={
                  <>
                    One after the other: each agent restarts and does not answer for a short while, then the next one starts. Running containers and the proxy are not touched. A server that is busy is skipped, and the run stops at the first server that does not
                    update.
                    <ul className="mt-2 list-disc pl-5">
                      {plan.oneClick.map((s) => (
                        <li key={s.id}>
                          {s.name} <span className="font-mono text-xs">{s.version}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                }
                confirmLabel={`Update ${count} ${count === 1 ? "server" : "servers"}`}
                onConfirm={confirm}
              />
            ) : undefined
          }
        >
          {plan.legacy.length > 0 && (
            <p>
              {plan.legacy.map((s, i) => (
                <span key={s.id}>
                  {i > 0 && ", "}
                  <Link href={`${serverHref(s.id)}/update`}>{s.name}</Link>
                </span>
              ))}{" "}
              {plan.legacy.length === 1 ? "needs" : "need"} the update done once over SSH or with its command, which also sets up one-click updates.
            </p>
          )}
        </Callout>
      ) : null}
      {rows !== null && (
        <ol className="grid gap-1.5 rounded-lg border px-4 py-3 text-[13px]" aria-live="polite" data-testid="update-all-progress">
          {rows.map((row) => {
            const Icon = ICON[row.status];
            return (
              <li key={row.id} className="flex items-start gap-2.5" data-status={row.status}>
                <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", row.status === "updating" && "animate-spin text-accent-text", row.status === "done" && "text-success-text", (row.status === "failed" || row.status === "rolled_back") && "text-danger-text", row.status === "skipped" && "text-warning-text", (row.status === "queued" || row.status === "not_started") && "text-faint")} />
                <span className="min-w-0">
                  <Link href={`${serverHref(row.id)}/update`} className="font-medium text-fg hover:underline">
                    {row.name}
                  </Link>
                  <span className="text-muted"> — {row.text}</span>
                  {row.busy && row.busy.length > 0 && (
                    <ul className="mt-0.5 list-disc pl-5 text-muted">
                      {row.busy.map((b) => (
                        <li key={b}>{b}</li>
                      ))}
                    </ul>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {!running && <StepUpAction error={rows?.find((r) => isStepUpError(r.text))?.text} />}
    </div>
  );
}
