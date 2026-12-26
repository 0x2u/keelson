"use client";

import { PlayIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { backupDatabaseAction } from "@/app/database-actions";
import { runJobAction } from "@/app/job-actions";
import type { Ref } from "@/contract/types";
import { DisabledWithReason, GatedButton, showOutcomeToast, toastActionError } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { ICONS } from "@/components/ui/icons";
import { refKey } from "@/lib/agent-core";
import { databaseRunToast } from "@/lib/database-view-core";
import { runToast } from "@/lib/job-view-core";

/** Starts a run of a job or a backup of a database, and says where to follow it. The button and the menu of the console press it. */
export function useRunNow(serverId: string, service: Ref, kind: "job" | "backup"): { run: () => void; pending: boolean; label: string } {
  const router = useRouter();
  const [pending, start] = useTransition();
  const backup = kind === "backup";
  function run() {
    start(async () => {
      const result = await (backup ? backupDatabaseAction(serverId, service) : runJobAction(serverId, service));
      if (!result.ok) {
        toastActionError(backup ? `Could not back up ${refKey(service)}` : `Could not start ${refKey(service)}`, result.error);
        return;
      }
      showOutcomeToast(backup ? databaseRunToast(serverId, service, result.value.id, "backup") : runToast(serverId, service, result.value.id), (href) => router.push(href));
      // The run goes on after the answer: the page shows it as running now, and the page that is open keeps following it.
      router.refresh();
    });
  }
  return { run, pending, label: backup ? "Back up now" : "Run now" };
}

/**
 * Starts a run of a service now: a job's ("Run now") or a database's backup ("Back up now"). The run is recorded like a
 * scheduled one, with trigger "manual". The toast stays until dismissed and links to the run's output. A server without the
 * deploy secret (`canDeploy` false) shows the button disabled as "Read-only server"; `blocked` says why nothing can start
 * now (a run already going, a job switched off) and disables it with that reason.
 */
export function RunJobButton({
  serverId,
  service,
  kind = "job",
  blocked,
  canDeploy,
  size = "sm",
  variant = "secondary",
}: {
  serverId: string;
  service: Ref;
  kind?: "job" | "backup";
  /** Why nothing can start now, or nothing. */
  blocked?: string | null;
  canDeploy: boolean;
  /** `xs` in table rows. */
  size?: "sm" | "xs" | "md";
  variant?: "primary" | "secondary" | "ghost";
}) {
  const { run, pending, label } = useRunNow(serverId, service, kind);
  const icon = kind === "backup" ? <ICONS.backup aria-hidden /> : <PlayIcon aria-hidden />;
  const name = `${label}: ${refKey(service)}`;

  if (canDeploy && blocked) {
    return (
      <DisabledWithReason reason={blocked}>
        <Button type="button" variant={variant} size={size} disabled aria-label={name}>
          {icon}
          {label}
        </Button>
      </DisabledWithReason>
    );
  }
  return (
    <GatedButton needs="deploy" canDeploy={canDeploy} type="button" variant={variant} size={size} onClick={run} loading={pending} aria-label={name}>
      {icon}
      {label}
    </GatedButton>
  );
}
