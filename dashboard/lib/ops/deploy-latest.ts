import "server-only";
import type { Deployment, Ref } from "@/contract/types";
import type { Handoff } from "@/lib/handoff-core";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { deploy } from "@/lib/ops/deployments";
import { failure, fromError, invalid, type OpResult } from "@/lib/ops/result";
import { RepoReadError, headOf } from "@/lib/repo-read";
import { githubRepoOf } from "@/lib/source-archive-core";

/**
 * Deploys the newest commit of the branch the project's file names (`source.branch`; the repository's default branch when the
 * file names none). For a project that has no push webhook: the dashboard reads the head of the branch (as the public when no
 * GitHub connection reaches the repository), and deploys that commit exactly as a deploy of a commit does, so a service that
 * builds elsewhere is handed to its builder and the audit line is the deployment's.
 */
export async function deployLatest(ctx: OpsContext, input: { ref: Ref; idempotencyKey?: string }): Promise<OpResult<Deployment | Handoff>> {
  const refused = requireScope(ctx, "deploy");
  if (refused) return refused;
  let source;
  try {
    source = (await ctx.agent.get("GET /v2/projects/{project}", { params: { project: input.ref.project }, fresh: true })).source;
  } catch (err) {
    return fromError(err);
  }
  const repo = githubRepoOf(source);
  if (!repo) return invalid("source", "This project's code does not come from a GitHub repository, so there is no latest commit to read. Name a version or a commit instead.");
  let head;
  try {
    head = await headOf(repo, source?.branch || undefined);
  } catch (err) {
    if (!(err instanceof RepoReadError)) throw err;
    return err.status === 404 ? failure("not_found", err.message, 404) : failure("unavailable", err.message, 502);
  }
  return deploy(ctx, { ref: input.ref, sha: head.sha, ...(source?.branch ? { branch: source.branch } : {}), ...(head.committedAt ? { committedAt: head.committedAt } : {}), idempotencyKey: input.idempotencyKey });
}
