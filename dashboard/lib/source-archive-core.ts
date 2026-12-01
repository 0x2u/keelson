import type { SourceRef } from "@/contract/types";

// Where the agent downloads the code of a commit from. Pure: the token comes from the caller.

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA = /^[0-9a-f]{40,64}$/;

/** The archive of a commit on GitHub (the API redirects to codeload.github.com: both are hosts a build may download from by default). */
export function githubArchive(repo: string, sha: string, token: string): SourceRef | undefined {
  if (!REPO.test(repo) || !SHA.test(sha) || token === "") return undefined;
  return { url: `https://api.github.com/repos/${repo}/tarball/${sha}`, token };
}

/** The repository a project's code comes from, when it is on GitHub: a project with no provider named is read as GitHub, as the file's `source.repo` is. */
export function githubRepoOf(source: { provider?: string; repo?: string } | undefined): string | undefined {
  if (!source?.repo) return undefined;
  if (source.provider && source.provider !== "github") return undefined;
  return REPO.test(source.repo) ? source.repo : undefined;
}
