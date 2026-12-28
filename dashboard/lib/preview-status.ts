import "server-only";
import type { DatabaseSync } from "node:sqlite";
import type { Deployment } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { AgentError } from "@/lib/agent-core";
import { db } from "@/lib/db";
import { GithubAppError, postCommitStatus } from "@/lib/github-app";
import { githubToken } from "@/lib/ops/source-for";
import { endedStatus, lostStatus, pendingStatus, refusedStatus, type CommitStatus } from "@/lib/preview-status-core";
import { getCredentials } from "@/lib/servers";

// The commit status of a pull request's preview. The webhook writes down what it started (followPreview) and answers GitHub at
// once; the worker says "deploying", then how it ended, and forgets it. Kept in the database, so a restart loses none.

const TICK_MS = 5_000;
/** How long a deployment is followed: longer than any build may take, its wait in the queue included. */
export const FOLLOW_MS = 6 * 3_600_000;

/** A preview the webhook asked for, at one commit. */
export interface FollowedPreview {
  serverId: string;
  project: string;
  /** `pr-<n>`. */
  name: string;
  repo: string;
  sha: string;
  /** Where the preview answers; null when none of its services has a route. */
  domain: string | null;
  /** One per service; null when the server refused the request. */
  deploymentIds: string[] | null;
}

export interface StatusHost {
  /** A deployment as its server knows it, null when it does not have it; undefined when the server is not registered. Throws when it does not answer. */
  deployment(serverId: string, id: string): Promise<Pick<Deployment, "service" | "status"> | null | undefined>;
  /** False when no GitHub credential reaches the repository. */
  post(repo: string, sha: string, status: CommitStatus): Promise<boolean>;
}

const realHost: StatusHost = {
  async deployment(serverId, id) {
    const server = getCredentials(serverId);
    if (!server || server.unreadable) return undefined;
    try {
      return await agentFor(server).get("GET /v2/deployments/{id}", { params: { id }, fresh: true });
    } catch (err) {
      if (err instanceof AgentError && err.status === 404) return null;
      throw err;
    }
  },
  async post(repo, sha, status) {
    const token = await githubToken(repo);
    if (!token) return false;
    await postCommitStatus(repo, sha, status, token);
    return true;
  },
};

interface Row {
  id: number;
  server_id: string;
  project: string;
  name: string;
  repo: string;
  sha: string;
  domain: string | null;
  deployment_ids: string | null;
  told: number;
  created_at: number;
}

/** Has the worker say on the pull request how this preview goes. The same commit deployed again is followed anew. */
export function followPreview(p: FollowedPreview, now = Date.now(), database: DatabaseSync = db()): void {
  database
    .prepare("INSERT OR REPLACE INTO preview_statuses (server_id, project, name, repo, sha, domain, deployment_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(p.serverId, p.project, p.name, p.repo, p.sha, p.domain, p.deploymentIds && JSON.stringify(p.deploymentIds), now);
}

/** What there is to say now: `last` when nothing follows it. undefined: the server is gone, and nobody can tell any more. */
async function sayOf(host: StatusHost, row: Row, now: number): Promise<{ status: CommitStatus; last: boolean } | undefined> {
  if (row.deployment_ids === null) return { status: refusedStatus(row.project), last: true };
  try {
    const deployments: (Pick<Deployment, "service" | "status"> | null)[] = [];
    for (const id of JSON.parse(row.deployment_ids) as string[]) {
      const d = await host.deployment(row.server_id, id);
      if (d === undefined) return undefined;
      deployments.push(d);
    }
    const ended = endedStatus(row.project, row.domain, deployments);
    if (ended) return { status: ended, last: true };
  } catch {
    // The server does not answer: it is asked again at the next pass.
  }
  return now - row.created_at > FOLLOW_MS ? { status: lostStatus(row.project), last: true } : { status: pendingStatus(row.project), last: false };
}

async function advance(host: StatusHost, row: Row, now: number, database: DatabaseSync): Promise<void> {
  // By id: the same commit deployed again meanwhile is another row.
  const forget = () => database.prepare("DELETE FROM preview_statuses WHERE id = ?").run(row.id);
  const say = await sayOf(host, row, now);
  if (!say) return void forget();
  if (!say.last && row.told === 1) return;
  try {
    if (!(await host.post(row.repo, row.sha, say.status)) || say.last) forget();
    else database.prepare("UPDATE preview_statuses SET told = 1 WHERE id = ?").run(row.id);
  } catch (err) {
    // GitHub out of reach is tried again; a refusal (a token without the permission) would be the same next time.
    const again = err instanceof GithubAppError && (err.status === 0 || err.status >= 500) && now - row.created_at <= FOLLOW_MS;
    if (again) return;
    console.warn(`Keelson: the status of ${row.project}@${row.name} was not posted on ${row.repo}: ${(err as Error).message}`);
    forget();
  }
}

const holder = globalThis as unknown as { keelsonPreviewStatusTimer?: ReturnType<typeof setInterval>; keelsonPreviewStatusBusy?: boolean };

/** One pass over the previews being followed; does nothing while another pass runs. */
export async function tickPreviewStatuses(host: StatusHost = realHost, now = Date.now(), database: DatabaseSync = db()): Promise<void> {
  if (holder.keelsonPreviewStatusBusy) return;
  holder.keelsonPreviewStatusBusy = true;
  try {
    const rows = database.prepare("SELECT * FROM preview_statuses ORDER BY id").all() as unknown as Row[];
    await Promise.all(rows.map((row) => advance(host, row, now, database)));
  } finally {
    holder.keelsonPreviewStatusBusy = false;
  }
}

/** Starts the worker, once per process. */
export function startPreviewStatusWorker(): void {
  if (holder.keelsonPreviewStatusTimer) return;
  holder.keelsonPreviewStatusTimer = setInterval(() => void tickPreviewStatuses(), TICK_MS);
  holder.keelsonPreviewStatusTimer.unref();
}
