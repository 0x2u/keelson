/**
 * Pure rules of the commit status a pull request shows for its preview: whether it is up, and where. No database, no network.
 *
 * What it says is read by everyone who can read the repository, so it never carries an error's text or this dashboard's address.
 */

import type { Deployment } from "@/contract/types";

export interface CommitStatus {
  state: "pending" | "success" | "failure" | "error";
  /** The name the status goes by on GitHub: a new one with the same name replaces it. */
  context: string;
  description: string;
  /** Where its *Details* link goes. */
  target_url?: string;
}

/** GitHub refuses a longer description. */
const DESCRIPTION_MAX = 140;

const statusOf = (project: string, state: CommitStatus["state"], description: string, url?: string): CommitStatus => ({
  state,
  context: `Keelson preview: ${project}`,
  description: description.length > DESCRIPTION_MAX ? `${description.slice(0, DESCRIPTION_MAX - 1)}…` : description,
  ...(url ? { target_url: url } : {}),
});

/** What is said while the deployments of the preview run. */
export const pendingStatus = (project: string): CommitStatus => statusOf(project, "pending", "Deploying the preview");
/** What is said when the server did not take the request. */
export const refusedStatus = (project: string): CommitStatus => statusOf(project, "failure", "The preview could not start: Keelson says why, in Environments");
/** What is said when nobody could tell how it ended. */
export const lostStatus = (project: string): CommitStatus => statusOf(project, "error", "Keelson did not see how this deployment ended");

const FAILED: ReadonlySet<Deployment["status"]> = new Set(["failed", "rolled_back", "rollback_failed", "blocked"]);

/**
 * How the deployments of a preview ended, one per service, or undefined while that is not known. `null` stands for a
 * deployment the server does not have any more. One that failed is enough to conclude: the preview is not what was pushed.
 */
export function endedStatus(project: string, domain: string | null, deployments: readonly (Pick<Deployment, "service" | "status"> | null)[]): CommitStatus | undefined {
  const failed = deployments.find((d) => d !== null && FAILED.has(d.status));
  if (failed) return statusOf(project, "failure", `${failed.service} did not deploy: its log is in Keelson`);
  if (deployments.some((d) => d?.status === "pending" || d?.status === "running")) return undefined;
  if (deployments.some((d) => d === null)) return statusOf(project, "error", "The preview was removed");
  if (deployments.some((d) => d?.status === "cancelled")) return statusOf(project, "error", "The deployment was cancelled");
  return statusOf(project, "success", "The preview is online", domain ? `https://${domain}` : undefined);
}
