import "server-only";
import { fleetSnapshot, refreshServer } from "@/lib/fleet-cache";
import { installationToken } from "@/lib/github-app";
import { githubConnection } from "@/lib/integrations";
import { githubArchive, githubPublicArchive, githubRepoOf } from "@/lib/source-archive-core";
import type { OpsContext } from "@/lib/ops/context";

/** A token that reaches the repository: the GitHub App's short-lived one, else the stored personal token; undefined with neither. */
export async function githubToken(repo: string): Promise<string | undefined> {
  try {
    return await installationToken(repo);
  } catch {
    return githubConnection()?.token;
  }
}

/**
 * The `sourceFor` of the contexts that deploy a commit: the repository of the project (from the server's own view of its file),
 * a token for it (the GitHub App's short-lived one, else the stored personal token), and the archive of the commit. Nothing to
 * say, and the agent decides: undefined when the project names no GitHub repository. With no GitHub credential that reaches the
 * repository the source is the public one (no token, marked public): a public repository builds, and a private one is refused
 * by GitHub with a message that says so.
 */
export function sourceFor(serverId: string): NonNullable<OpsContext["sourceFor"]> {
  return async (ref, sha) => {
    const known = async () => (await fleetSnapshot(serverId))?.projects.find((p) => p.name === ref.project);
    let project = await known();
    if (!project) {
      // Written a moment ago (the first deployment of a new project): the snapshot does not have it yet.
      await refreshServer(serverId, [{ kind: "project", project: ref.project }]);
      project = await known();
    }
    const repo = githubRepoOf(project?.source);
    if (!repo) return undefined;
    const token = await githubToken(repo);
    return token ? githubArchive(repo, sha, token) : githubPublicArchive(repo, sha);
  };
}
