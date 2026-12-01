import type { DeploymentSummary, ServiceView } from "@/contract/types";

/**
 * What the agent is in the middle of: stopping it then would leave a deployment half done (a new container started and
 * the old one still serving) or kill a run of a job or a backup. One line per thing, for the operator to read.
 */
export function busyWork(deployments: readonly DeploymentSummary[], services: readonly ServiceView[]): string[] {
  const busy: string[] = [];
  for (const d of deployments) if (d.status === "running") busy.push(`a deployment of ${d.service}${d.env === "production" ? "" : ` in ${d.env}`} (${d.version})`);
  for (const s of services) {
    if (s.job?.last_run?.status === "running" && s.job.action !== "backup") busy.push(`the job ${s.service}`);
    if (s.database?.backups?.last_run?.status === "running") busy.push(`a backup of ${s.service}`);
  }
  return busy;
}
