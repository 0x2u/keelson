import "server-only";
import { z } from "zod";
import { GithubAppError, installationToken } from "@/lib/github-app";
import { isBranchName, parseRepo } from "@/lib/github-core";
import { githubAppSummary, githubConnection } from "@/lib/integrations";
import { wantedFiles, type RepoSnapshot } from "@/lib/stack-detect-core";

// Reading a repository for the new-project wizard: its list of files and the text of the few that say what it is, through the
// GitHub connection (the App's installation token, else the personal token, else nothing: a public repository still reads).
// Read-only, and nothing read is kept.

const API = "https://api.github.com";
const TIMEOUT_MS = 8000;
/** A file larger than this is not read: it is not a manifest. */
const MAX_FILE_BYTES = 200 * 1024;

/** Why the repository could not be read: the message says what to change, and never holds a token. */
export class RepoReadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "RepoReadError";
  }
}

/** What reading needs from outside: the HTTP client and the token for a repository. Replaced in tests. */
export interface ReadDeps {
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** null: no connection, read as the public. */
  token(repo: string): Promise<string | null>;
}

const defaultDeps: ReadDeps = {
  fetch: (url, init) => fetch(url, init),
  async token(repo) {
    if (githubAppSummary() !== null) {
      try {
        return await installationToken(repo);
      } catch (err) {
        if (!(err instanceof GithubAppError)) throw err;
        // The App is not installed on this repository: a personal token may still reach it.
      }
    }
    return githubConnection()?.token ?? null;
  },
};

export interface RepoRead {
  repo: string;
  /** The branch that was read. */
  branch: string;
  defaultBranch: string;
  private: boolean;
  snapshot: RepoSnapshot;
  /** The repository has more files than GitHub lists in one answer: the detection works from what was listed. */
  truncated: boolean;
}

const RepoInfo = z.object({ default_branch: z.string().min(1), private: z.boolean().optional() });
const Tree = z.object({ tree: z.array(z.object({ path: z.string(), type: z.string(), size: z.number().optional() })), truncated: z.boolean().optional() });

const unexpected = () => new RepoReadError("GitHub's answer was not what was expected.", 0);

async function request(deps: ReadDeps, token: string | null, path: string, accept = "application/vnd.github+json"): Promise<Response> {
  let res: Response;
  try {
    res = await deps.fetch(`${API}${path}`, {
      headers: { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), Accept: accept, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "keelson-dashboard" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new RepoReadError("Could not reach api.github.com. Check this dashboard's internet access.", 0);
  }
  if (res.ok) return res;
  if (res.status === 404) throw new RepoReadError("GitHub has no such repository or branch, or the connection cannot see it. Connect GitHub in Settings > Connections for a private repository.", 404);
  if (res.status === 409) throw new RepoReadError("This repository is empty. Push a first commit, then add it.", 409);
  if (res.status === 401) throw new RepoReadError("GitHub rejected the connection's token. It may have expired: connect a new one in Settings > Connections.", 401);
  if (res.status === 403 || res.status === 429) throw new RepoReadError("GitHub refused the request: the connection may lack read access to the contents, or its request limit is used up.", res.status);
  throw new RepoReadError(`GitHub answered with status ${res.status}.`, res.status);
}

async function json<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await res.json().catch(() => undefined));
  if (!parsed.success) throw unexpected();
  return parsed.data;
}

const segments = (p: string): string => p.split("/").map(encodeURIComponent).join("/");

/**
 * Reads a repository: the file list of `branch` (the default branch when it is not given) and the text of the files the
 * detection asks for. Throws RepoReadError.
 */
export async function readRepo(input: string, branch?: string, deps: ReadDeps = defaultDeps): Promise<RepoRead> {
  const repo = parseRepo(input);
  if (!repo) throw new RepoReadError("That is not a GitHub repository: write it as owner/name or paste its address.", 0);
  if (branch !== undefined && branch !== "" && !isBranchName(branch)) throw new RepoReadError("That is not a valid branch name.", 0);
  let token: string | null;
  try {
    token = await deps.token(repo);
  } catch (err) {
    if (err instanceof GithubAppError) throw new RepoReadError(err.message, err.status);
    throw new RepoReadError("The connection to GitHub could not be used.", 0);
  }
  const info = await json(await request(deps, token, `/repos/${repo}`), RepoInfo);
  const ref = branch === undefined || branch === "" ? info.default_branch : branch;
  const tree = await json(await request(deps, token, `/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`), Tree);
  const files = tree.tree.filter((e) => e.type === "blob").map((e) => e.path);
  const sizes = new Map(tree.tree.map((e) => [e.path, e.size ?? 0]));

  const texts: Record<string, string> = {};
  await Promise.all(
    wantedFiles(files)
      .filter((path) => (sizes.get(path) ?? 0) <= MAX_FILE_BYTES)
      .map(async (path) => {
        try {
          const res = await request(deps, token, `/repos/${repo}/contents/${segments(path)}?ref=${encodeURIComponent(ref)}`, "application/vnd.github.raw+json");
          texts[path] = await res.text();
        } catch (err) {
          // A file that cannot be read is a file the detection does without; a refusal of the whole connection is not.
          if (err instanceof RepoReadError && err.status !== 404 && err.status !== 0) throw err;
        }
      }),
  );
  return { repo, branch: ref, defaultBranch: info.default_branch, private: info.private === true, snapshot: { files, texts }, truncated: tree.truncated === true };
}
