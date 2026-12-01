import "server-only";
import { fleetSnapshot } from "@/lib/fleet-cache";
import { installationToken } from "@/lib/github-app";
import { githubConnection } from "@/lib/integrations";
import { githubArchive, githubRepoOf } from "@/lib/source-archive-core";
import type { OpsContext } from "@/lib/ops/context";

/**
 * The `sourceFor` of the contexts that deploy a commit: the repository of the project (from the server's own view of its file),
 * a token for it (the GitHub App's short-lived one, else the stored personal token), and the archive of the commit. Nothing to
 * say, and the agent decides: undefined when the project names no GitHub repository or no GitHub credential is connected.
 */
export function sourceFor(serverId: string): NonNullable<OpsContext["sourceFor"]> {
  return async (ref, sha) => {
    const project = (await fleetSnapshot(serverId))?.projects.find((p) => p.name === ref.project);
    const repo = githubRepoOf(project?.source);
    if (!repo) return undefined;
    let token: string | undefined;
    try {
      token = await installationToken(repo);
    } catch {
      token = githubConnection()?.token;
    }
    return token ? githubArchive(repo, sha, token) : undefined;
  };
}
