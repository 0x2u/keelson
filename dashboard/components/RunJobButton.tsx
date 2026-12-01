"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { backupDatabaseAction } from "@/app/database-actions";
import { runJobAction } from "@/app/job-actions";
import type { Ref } from "@/contract/types";
import { GatedButton } from "@/components/GatedButton";
import { showOutcomeToast } from "@/components/outcome-toast";
import { toastActionError } from "@/components/unlock";
import { refKey } from "@/lib/agent-core";
import { databaseRunToast } from "@/lib/database-view-core";
import { runToast } from "@/lib/job-view-core";

/**
 * Starts a run of a service now: a job's ("Run now") or a database's backup ("Back up now"). The run is recorded like a
 * scheduled one, with trigger "manual". The toast stays until dismissed and links to the run's output. A server without the
 * deploy secret (`canDeploy` false) shows the button disabled as "Read-only server".
 */
export function RunJobButton({
  serverId,
  service,
  kind = "job",
  disabled,
  canDeploy,
  size = "sm",
}: {
  serverId: string;
  service: Ref;
  kind?: "job" | "backup";
  /** Why nothing can start now (a run already going, a job switched off), or nothing. */
  disabled?: boolean;
  canDeploy: boolean;
  /** `xs` in table rows. */
  size?: "sm" | "xs";
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const backup = kind === "backup";
  const label = backup ? "Back up now" : "Run now";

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

  return (
    <GatedButton canDeploy={canDeploy} type="button" variant="outline" size={size} onClick={run} loading={pending} disabled={disabled} aria-label={`${label}: ${refKey(service)}`}>
      {label}
    </GatedButton>
  );
}
