import "server-only";
import type { ServiceView } from "@/contract/types";
import { deploy } from "@/lib/ops/deployments";
import type { OpsContext } from "@/lib/ops/context";
import { headOf } from "@/lib/repo-read";
import { githubRepoOf } from "@/lib/source-archive-core";

/** Whether the services that build from the repository wait for a release: only a tag deploys them, so the newest commit is not theirs. */
const waitsForTag = (s: ServiceView): boolean => s.triggers.tag !== undefined && !s.triggers.push;

/**
 * Starts the first deployment of a new project: its production services that nothing has deployed yet. A
 * managed database is created; the others are declared, there is nothing to start. One that runs an image deploys what its file names, exactly as the Deploy button does with the field left empty; one that is made
 * from the repository deploys the newest commit of the branch the file names, as "Deploy latest" does. Left alone: what only a
 * release tag deploys, and what is made from a directory of the server (it has no commit to read). Each start is audited as a
 * deployment.
 *
 * It never fails the creation: the project exists once its file is written, and a deployment that does not start (a missing
 * secret, an image that is not there) is told by the project page, which is where the person goes next. Returns how many started.
 */
export async function deployNewServices(ctx: OpsContext, project: string): Promise<number> {
  let services;
  try {
    services = (await ctx.agent.get("GET /v2/projects/{project}/services", { params: { project }, query: { env: "production", limit: 100 }, fresh: true })).items;
  } catch {
    return 0;
  }
  const never = services.filter((s) => s.enabled && s.version === undefined && s.last_deployment === undefined);
  const databases = never.filter((s) => s.database?.managed);
  const fresh = never.filter((s) => s.kind !== "database");
  const fromImage = fresh.filter((s) => s.kind === "container" && s.plan?.image !== undefined && s.plan.build === undefined);
  const fromSource = fresh.filter((s) => (s.plan?.build !== undefined || s.kind === "static" || s.kind === "files") && !waitsForTag(s));
  let started = 0;
  for (const s of [...databases, ...fromImage]) {
    const result = await deploy(ctx, { ref: { project: s.project, service: s.service, env: s.env }, trigger: "manual" });
    if (result.ok) started++;
  }
  const newest = fromSource.length > 0 ? await newestCommit(ctx, project) : undefined;
  if (newest === undefined) return started;
  for (const s of fromSource) {
    const result = await deploy(ctx, { ref: { project: s.project, service: s.service, env: s.env }, ...newest, trigger: "manual" });
    if (result.ok) started++;
  }
  return started;
}

/** The newest commit of the project's branch, read once for all its services; nothing when the code is not on GitHub or cannot be read. */
async function newestCommit(ctx: OpsContext, project: string): Promise<{ sha: string; branch?: string; committedAt?: string } | undefined> {
  try {
    const { source } = await ctx.agent.get("GET /v2/projects/{project}", { params: { project }, fresh: true });
    const repo = githubRepoOf(source);
    if (!repo) return undefined;
    const head = await headOf(repo, source?.branch || undefined);
    return { sha: head.sha, ...(source?.branch ? { branch: source.branch } : {}), ...(head.committedAt ? { committedAt: head.committedAt } : {}) };
  } catch {
    return undefined;
  }
}
