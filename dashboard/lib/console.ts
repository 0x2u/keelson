import "server-only";
import type { Ref } from "@/contract/types";
import { commitInfos, knownCommits } from "@/lib/commit-info";
import { consoleCommits, consoleOperations, type Operation } from "@/lib/console-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import type { CommitInfo } from "@/lib/github-core";
import { listHandoffs } from "@/lib/handoff";

// What the console needs beside the snapshots: the builds this dashboard carries between servers, and what the commits are called.

/** The handoffs the lists look at: enough for every service that builds elsewhere. */
const HANDOFFS = 60;

/**
 * The operations, and the names of the commits they and the services are about; GitHub is asked for a moment for the ones
 * nobody told of. `about` keeps the operations of some services, before the list is cut to its length.
 */
export async function consoleData(all: readonly ServerSnapshot[], now: number, about?: (ref: Ref) => boolean): Promise<{ operations: Operation[]; commits: Record<string, CommitInfo> }> {
  const snapshots = about ? all.map((s) => ({ ...s, deployments: s.deployments.filter(about) })) : all;
  const handoffs = listHandoffs(HANDOFFS).filter((h) => !about || about(h));
  const commits = await commitInfos(consoleCommits(snapshots, handoffs));
  const operations = consoleOperations(snapshots, now, { handoffs, commits });
  return { operations: about ? operations.filter((o) => about(o.ref)) : operations, commits };
}

/** What is under way now, for the line at the foot of every page: nobody is asked. */
export function underWay(snapshots: readonly ServerSnapshot[], now: number): Operation[] {
  const handoffs = listHandoffs(HANDOFFS);
  return consoleOperations(snapshots, now, { handoffs, commits: knownCommits(consoleCommits(snapshots, handoffs)) }).filter((o) => o.live);
}
