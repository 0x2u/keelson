"use client";

import { ArrowUpCircleIcon, CircleCheckIcon, LoaderCircleIcon } from "lucide-react";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { startAgentUpdateAction } from "@/app/agent-update-actions";
import { ConfirmDialog } from "@/components/kit/actions";
import { WizardCard } from "@/components/servers/install";
import { useAgentUpdateRun } from "@/components/servers/useAgentUpdateRun";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import { serverHref } from "@/lib/nav-core";
import type { Run } from "@/lib/agent-update-core";
import { cn } from "@/lib/utils";

/** What the update does, said once where the operator confirms it and on the card. */
const WHAT_HAPPENS = "This dashboard sends the agent it carries to the server, which checks it, installs it and restarts the agent. Running containers and the proxy are not touched, and the settings, secrets and projects are kept. If the new version does not start, the previous one is put back by itself.";

/**
 * Updates the agent of one server with one click: confirm (and unlock when step-up is on), then follow the run until the new
 * version answers. The agent restarts, so for a while it does not answer: that is part of the run, not a failure. `resume` is a
 * run that was already going when the page opened (a reload, a second tab).
 *
 * The page renders this in one place whatever the server answers, because the server's answers change during the run (it does
 * not answer while it restarts, then it runs the new version): `update` offers the button, `current` says the agent is up to date,
 * `none` offers nothing. `legacy` (the SSH wizard or the command, rendered by the page) shows when no run is on screen.
 */
export function AgentUpdatePanel({
  serverId,
  serverName,
  running,
  target,
  mode,
  resume,
  legacy,
}: {
  serverId: string;
  serverName: string;
  running: string;
  target: string;
  mode: "update" | "current" | "none";
  resume: Run | null;
  legacy: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string[] | null>(null);
  const [pending, startTransition] = useTransition();
  const { run, view, begin, clear } = useAgentUpdateRun(serverId, resume);

  function request(force: boolean) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await startAgentUpdateAction(serverId, { force });
        if (result.ok) {
          setOpen(false);
          setBusy(null);
          begin({ target: result.version, requestedAt: result.requestedAt, baseline: result.baseline });
        } else if (result.code === "busy") {
          setOpen(false);
          setBusy(result.busy ?? []);
        } else {
          setBusy(null);
          setError(result.error);
        }
      } catch {
        setError("The dashboard did not answer.");
      }
    });
  }

  if (run !== null) {
    const kind = view?.kind ?? "waiting";
    const ended = view !== null && !view.polling;
    const bad = kind === "failed" || kind === "stalled" || kind === "rolled_back";
    return (
      <WizardCard title={`Update ${serverName}`} description={WHAT_HAPPENS}>
        <div className="grid gap-2" role="status" data-testid="agent-update-progress" data-kind={kind}>
          <p className={cn("flex items-center gap-2 text-[13px] font-medium", bad ? "text-danger-text" : kind === "done" ? "text-success-text" : "text-fg")}>
            {!ended && <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />}
            {kind === "done" && <CircleCheckIcon className="size-4" aria-hidden />}
            {view?.text ?? "Waiting for the server to start the update…"}
          </p>
          {view?.detail && <p className="text-xs leading-5 text-muted">{view.detail}</p>}
          {kind === "restarting" && <p className="text-xs leading-5 text-muted">The agent restarts during the update and does not answer for a while: this is expected.</p>}
          {ended && (
            <div>
              {kind === "done" ? (
                <Button size="sm" asChild>
                  <Link href={serverHref(serverId)}>Back to {serverName}</Link>
                </Button>
              ) : (
                <Button type="button" size="sm" onClick={clear}>
                  Close
                </Button>
              )}
            </div>
          )}
        </div>
      </WizardCard>
    );
  }

  if (mode === "none") return <>{legacy}</>;
  if (mode === "current") {
    return (
      <>
        <Callout tone="success" title="Up to date">
          The agent runs <span className="font-mono text-fg">{running}</span>, the version this dashboard carries.
        </Callout>
        {legacy}
      </>
    );
  }

  return (
    <>
      <WizardCard
        title={`Update ${serverName} to ${target}`}
        description={WHAT_HAPPENS}
        footer={
          <ConfirmDialog
            open={open}
            onOpenChange={(next) => {
              if (next) setError(null);
              setOpen(next);
            }}
            trigger={
              <Button type="button" variant="primary" data-testid="agent-update-button">
                <ArrowUpCircleIcon />
                Update to {target}
              </Button>
            }
            title={`Update the agent of ${serverName} to ${target}?`}
            description="The agent restarts and does not answer for a short while. Running containers and the proxy are not touched. If the new version does not start, the previous one is put back by itself."
            confirmLabel={`Update to ${target}`}
            pending={pending}
            error={error}
            onConfirm={() => request(false)}
          />
        }
      >
        {busy !== null && (
          <Callout
            tone="warning"
            title="The agent is busy"
            actions={
              <Button type="button" size="sm" variant="danger" loading={pending} onClick={() => request(true)}>
                Update anyway
              </Button>
            }
          >
            <p>Replacing it now would interrupt what it is running. Wait for it to finish, or update anyway.</p>
            {busy.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {busy.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            )}
          </Callout>
        )}
        <p className="text-[13px] text-muted">
          Running <span className="font-mono text-fg">{running}</span>.
        </p>
      </WizardCard>
      <details className="group rounded-lg border px-4 py-3 text-[13px]" data-testid="agent-update-other-way">
        <summary className="cursor-pointer font-medium text-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent">Update another way (over SSH or with a command)</summary>
        <div className="mt-4 grid gap-6">{legacy}</div>
      </details>
    </>
  );
}
