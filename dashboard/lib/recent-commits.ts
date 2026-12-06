import "server-only";
import { fleetSnapshot } from "@/lib/fleet-cache";
import { githubCommits, GithubError } from "@/lib/github";
import { installationToken } from "@/lib/github-app";
import { githubRepoOf } from "@/lib/source-archive-core";
import { githubConnection } from "@/lib/integrations";
import { COMMITS_UNAVAILABLE, commitChoices, type CommitsState } from "@/lib/recent-commits-core";

/** Where a project's code is read from when no branch is named: what the file's `source.branch` defaults to. */
const DEFAULT_BRANCH = "main";

/**
 * The latest commits of the branch a project deploys from, newest first, for the deploy dialog. The repository and the branch
 * are the server's own view of the project's file; the credential is the GitHub App's short-lived token for that repository,
 * else the stored personal token, as for a deployment of a commit. Nothing here throws: a project with no GitHub repository, or
 * a repository that cannot be read, is a state the dialog shows, and typing a commit keeps working.
 */
export async function recentCommits(serverId: string, project: string): Promise<Exclude<CommitsState, { status: "idle" | "loading" }>> {
  const source = (await fleetSnapshot(serverId))?.projects.find((p) => p.name === project)?.source;
  const repo = githubRepoOf(source);
  if (!repo) return { status: "unavailable", reason: COMMITS_UNAVAILABLE.noSource };
  const branch = source?.branch || DEFAULT_BRANCH;
  let token: string | undefined;
  try {
    token = await installationToken(repo);
  } catch {
    token = githubConnection()?.token;
  }
  if (!token) return { status: "unavailable", reason: COMMITS_UNAVAILABLE.noAccess };
  try {
    return { status: "ready", repo, branch, items: commitChoices(await githubCommits(token, repo, branch), Date.now()) };
  } catch (err) {
    return { status: "unavailable", reason: err instanceof GithubError && err.status !== 0 ? `${err.message} You can still paste a commit.` : COMMITS_UNAVAILABLE.failed };
  }
}
