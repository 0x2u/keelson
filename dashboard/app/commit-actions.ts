"use server";

import { recentCommits } from "@/lib/recent-commits";
import type { CommitsState } from "@/lib/recent-commits-core";
import { requireSession } from "@/lib/session";

/** The latest commits of the branch a project deploys from, for the deploy dialog. Read-only: it spends a request of the GitHub quota and changes nothing. */
export async function recentCommitsAction(serverId: string, project: string): Promise<Exclude<CommitsState, { status: "idle" | "loading" }>> {
  await requireSession({ role: "deploy", project });
  return recentCommits(String(serverId), String(project));
}
