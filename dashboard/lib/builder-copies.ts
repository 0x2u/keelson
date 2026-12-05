import "server-only";
import type { ConfigOutcome, Issue } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { putConfig } from "@/lib/ops/config";
import type { OpsContext } from "@/lib/ops/context";
import { getCredentials, listServers } from "@/lib/servers";

// A project whose service builds on another server (`build.on`) has its file on both: the builder builds from its own copy
// (the Dockerfile, the build arguments and limits), the other runs what was built. A write on one of them must reach the
// other, or the next build silently uses the old recipe (handoff.ts refuses to start one when the two differ). The copy is
// written right after, with the very content the first agent stored, when it was the same as the first before the write;
// one that already differed is left alone, and the write says so.

/** The other servers that hold this project because one builds for the other: by `build.on` on either side. */
async function peersOf(server: { id: string; name: string }, project: string): Promise<{ id: string; name: string }[]> {
  const snapshots = await fleetSnapshots();
  const names = new Set<string>();
  for (const s of snapshots) {
    for (const service of s.projects.find((p) => p.name === project)?.services ?? []) {
      if (!service.build_on) continue;
      if (s.server.id === server.id) names.add(service.build_on);
      else if (service.build_on === server.name) names.add(s.server.name);
    }
  }
  names.delete(server.name);
  return listServers()
    .filter((s) => names.has(s.name))
    .map((s) => ({ id: s.id, name: s.name }));
}

/**
 * Writes `written` (a write of the project's file on `ctx.server` that the agent accepted) to the other servers' copies that
 * were the same as the written one before (`baseHash`; a write without one follows only to copies that the agent of `ctx`
 * would have accepted, which is any). Returns a warning for each copy that could not follow; none when there is no other.
 */
export async function followOtherCopies(ctx: OpsContext, project: string, baseHash: string | undefined, written: ConfigOutcome, comment: string | undefined): Promise<Issue[]> {
  const warnings: Issue[] = [];
  for (const peer of await peersOf(ctx.server, project)) {
    const creds = getCredentials(peer.id);
    const why = async (): Promise<string | undefined> => {
      if (!creds || creds.unreadable) return "its credentials cannot be read";
      const agent = agentFor(creds, ctx.actor.replace(/[^\x20-\x7e]/g, "?"));
      // The peer's write is a write of its own (its audit line, its history); it does not follow back.
      const peerCtx: OpsContext = { ...ctx, agent, server: peer, followCopies: undefined, handoff: undefined };
      const copy = await agent.get("GET /v2/projects/{project}/config", { params: { project }, fresh: true }).catch(() => undefined);
      if (!copy) return "it could not be read";
      if (copy.hash === written.hash) return undefined;
      if (baseHash !== undefined && copy.hash !== baseHash) return "it already differed before this change";
      const result = await putConfig(peerCtx, { project, content: written.content, baseHash: copy.hash, comment: `${comment ?? "edit"} (the same file as on ${ctx.server.name})` });
      return result.ok ? undefined : result.error.message;
    };
    const problem = await why();
    if (problem)
      warnings.push({
        severity: "warning",
        path: project,
        code: "copy_not_followed",
        message: `${peer.name} also holds this project (build.on) and its copy was not changed: ${problem}. Make it the same, or a build there uses the old file.`,
      });
  }
  return warnings;
}
