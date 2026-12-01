import "server-only";
import { z } from "zod";
import { isBranchName, parseBranchNames, parseCommit, parseCommits, parseRepo, parseRepoNames, parseRuns, type Commit, type WorkflowRun } from "@/lib/github-core";

const API = "https://api.github.com";
const TIMEOUT_MS = 8000;
/** How long an answer is reused, so that a page reload does not spend the hourly quota. */
const CACHE_SECONDS = 30;

export class GithubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GithubError";
  }
}

function explain(status: number, remaining: string | null): string {
  switch (status) {
    case 401:
      return "GitHub rejected the token. It may have expired or been revoked: connect a new one in Settings.";
    case 403:
    case 429:
      return remaining === "0"
        ? "GitHub's request limit for this token is used up. It resets within the hour."
        : "The token is not allowed to read this. Give it read access to the repository's contents and Actions.";
    case 404:
      return "GitHub does not know this repository, or the token cannot see it.";
    default:
      return `GitHub answered with status ${status}.`;
  }
}

async function get(token: string, path: string, query: Record<string, string> = {}, timeoutMs = TIMEOUT_MS): Promise<unknown> {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "keelson-dashboard",
      },
      next: { revalidate: CACHE_SECONDS },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new GithubError("Could not reach api.github.com. Check this server's internet access.", 0);
  }
  if (!res.ok) throw new GithubError(explain(res.status, res.headers.get("x-ratelimit-remaining")), res.status);
  return res.json();
}

const Account = z.object({ login: z.string() });

/** The account a token belongs to; throws GithubError when the token is not accepted. */
export async function githubAccount(token: string): Promise<string> {
  const parsed = Account.safeParse(await get(token, "/user"));
  if (!parsed.success) throw new GithubError("GitHub's answer was not what was expected.", 0);
  return parsed.data.login;
}

/** The repositories the token can see, most recently pushed first. */
export async function githubRepos(token: string): Promise<string[]> {
  return parseRepoNames(await get(token, "/user/repos", { per_page: "100", sort: "pushed", affiliation: "owner,collaborator,organization_member" }));
}

function checkedRepo(repo: string): string {
  const name = parseRepo(repo);
  if (!name) throw new GithubError("That is not a GitHub repository name.", 0);
  return name;
}

function checkedBranch(branch: string): string {
  if (!isBranchName(branch)) throw new GithubError("That is not a valid branch name.", 0);
  return branch;
}

/** The branches of a repository (the first hundred), for choosing the one that gets deployed. */
export async function githubBranches(token: string, repo: string): Promise<string[]> {
  return parseBranchNames(await get(token, `/repos/${checkedRepo(repo)}/branches`, { per_page: "100" }));
}

export async function githubCommits(token: string, repo: string, branch: string): Promise<Commit[]> {
  return parseCommits(await get(token, `/repos/${checkedRepo(repo)}/commits`, { sha: checkedBranch(branch), per_page: "25" }));
}

/** One commit by its full sha; null when GitHub's answer is not what was expected. Throws GithubError. */
export async function githubCommit(token: string, repo: string, sha: string, timeoutMs: number): Promise<Commit | null> {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new GithubError("That is not a full commit hash.", 0);
  return parseCommit(await get(token, `/repos/${checkedRepo(repo)}/commits/${sha}`, {}, timeoutMs));
}

export async function githubRuns(token: string, repo: string, branch: string): Promise<WorkflowRun[]> {
  return parseRuns(await get(token, `/repos/${checkedRepo(repo)}/actions/runs`, { branch: checkedBranch(branch), per_page: "30" }));
}
