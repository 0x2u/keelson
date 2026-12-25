import "server-only";
import { commitInfos, knownCommits } from "@/lib/commit-info";
import { consoleCommits, consoleOperations, type Operation } from "@/lib/console-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import type { CommitInfo } from "@/lib/github-core";
import { listHandoffs } from "@/lib/handoff";

// What the console needs beside the snapshots: the builds this dashboard carries between servers, and what the commits are called.

/** The handoffs the lists look at: enough for every service that builds elsewhere. */
const HANDOFFS = 60;

/** The operations, and the names of the commits they and the services are about; GitHub is asked for a moment for the ones nobody told of. */
export async function consoleData(snapshots: readonly ServerSnapshot[], now: number): Promise<{ operations: Operation[]; commits: Record<string, CommitInfo> }> {
  const handoffs = listHandoffs(HANDOFFS);
  const commits = await commitInfos(consoleCommits(snapshots, handoffs));
  return { operations: consoleOperations(snapshots, now, { handoffs, commits }), commits };
}

/** What is under way now, for the line at the foot of every page: nobody is asked. */
export function underWay(snapshots: readonly ServerSnapshot[], now: number): Operation[] {
  const handoffs = listHandoffs(HANDOFFS);
  return consoleOperations(snapshots, now, { handoffs, commits: knownCommits(consoleCommits(snapshots, handoffs)) }).filter((o) => o.live);
}
