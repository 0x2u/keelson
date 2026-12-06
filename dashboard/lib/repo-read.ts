import "server-only";
import { z } from "zod";
import { GithubAppError, installationToken } from "@/lib/github-app";
import { isBranchName, isFullSha, parseCommit, parseRepoInput } from "@/lib/github-core";
import { rawFileUrl, readFailureMessage } from "@/lib/github-public-core";
import { githubAppSummary, githubConnection } from "@/lib/integrations";
import { wantedFiles, type RepoSnapshot } from "@/lib/stack-detect-core";

// Reading a repository for the new-project wizard: its list of files and the text of the few that say what it is, through the
// GitHub connection (the App's installation token, else the personal token, else nothing: a public repository still reads).
// Read-only, and nothing read is kept.
//
// With no credential the anonymous API quota (60 an hour per address) is all there is, so a read spends as little of it as it
// can: the repository (its default branch), the file list of the ref, and, only when the ref is a name that is not the default
// branch, one more to tell a branch from a tag. The text of the manifests comes from raw.githubusercontent.com, which is not the API.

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
  /** The clock, for how long a rate limit lasts; the real one when absent. */
  now?(): number;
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

/** What was read: a branch, a tag or a commit. */
export type RefKind = "branch" | "tag" | "commit";

export interface RepoRead {
  repo: string;
  /** The branch the project would follow: the one that was read, or the default branch when a tag or a commit was. */
  branch: string;
  defaultBranch: string;
  /** What was read (the branch, the tag or the commit) and which of them it is. */
  ref: { name: string; kind: RefKind };
  /** True when GitHub was read with no credential: no push webhook can exist for what was read. */
  anonymous: boolean;
  private: boolean;
  snapshot: RepoSnapshot;
  /** The repository has more files than GitHub lists in one answer: the detection works from what was listed. */
  truncated: boolean;
}

const RepoInfo = z.object({ default_branch: z.string().min(1), private: z.boolean().optional() });
const Tree = z.object({ tree: z.array(z.object({ path: z.string(), type: z.string(), size: z.number().optional() })), truncated: z.boolean().optional() });

const unexpected = () => new RepoReadError("GitHub's answer was not what was expected.", 0);

/** What a failed request is asked about: the repository itself, or the ref (branch, tag or commit) asked for in it. */
type Subject = "repository" | "ref" | "head";

function failed(res: Response, token: string | null, subject: Subject, now: () => number): RepoReadError {
  const said = readFailureMessage({
    status: res.status,
    authenticated: token !== null,
    subject,
    remaining: res.headers.get("x-ratelimit-remaining"),
    reset: res.headers.get("x-ratelimit-reset"),
    retryAfter: res.headers.get("retry-after"),
    now: now(),
  });
  if (said !== null) return new RepoReadError(said, res.status);
  if (res.status === 404) return new RepoReadError("GitHub has no such repository or branch, or the connection cannot see it. Connect GitHub in Settings > Connections for a private repository.", 404);
  if (res.status === 409) return new RepoReadError("This repository is empty. Push a first commit, then add it.", 409);
  if (res.status === 401) return new RepoReadError("GitHub rejected the connection's token. It may have expired: connect a new one in Settings > Connections.", 401);
  if (res.status === 403 || res.status === 429) return new RepoReadError("GitHub refused the request: the connection may lack read access to the contents, or its request limit is used up.", res.status);
  return new RepoReadError(`GitHub answered with status ${res.status}.`, res.status);
}

async function request(deps: ReadDeps, token: string | null, url: string, subject: Subject, accept = "application/vnd.github+json"): Promise<Response> {
  let res: Response;
  try {
    res = await deps.fetch(url, {
      headers: { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), Accept: accept, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "keelson-dashboard" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new RepoReadError(`Could not reach ${new URL(url).hostname}. Check this dashboard's internet access.`, 0);
  }
  if (res.ok) return res;
  throw failed(res, token, subject, deps.now ?? Date.now);
}

const api = (deps: ReadDeps, token: string | null, path: string, subject: Subject, accept?: string) => request(deps, token, `${API}${path}`, subject, accept);

async function json<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await res.json().catch(() => undefined));
  if (!parsed.success) throw unexpected();
  return parsed.data;
}

const segments = (p: string): string => p.split("/").map(encodeURIComponent).join("/");

/**
 * What the ref is: the default branch, a full hash, a tag the text said, or, for any other name, a branch when the repository has
 * one of that name and a tag when it does not. Only that last case spends a request.
 */
async function kindOf(deps: ReadDeps, token: string | null, repo: string, name: string, defaultBranch: string, said: "tag" | "commit" | undefined): Promise<RefKind> {
  if (said !== undefined) return said;
  if (isFullSha(name)) return "commit";
  if (name === defaultBranch) return "branch";
  try {
    await api(deps, token, `/repos/${repo}/branches/${segments(name)}`, "ref");
    return "branch";
  } catch (err) {
    if (err instanceof RepoReadError && err.status === 404) return "tag";
    throw err;
  }
}

/**
 * Reads a repository: the file list of `branch` (the default branch when it is not given; a tag or a commit works too, and the
 * repository field may carry it as `owner/name@ref` or as a github.com address) and the text of the files the detection asks for.
 * Throws RepoReadError.
 */
export async function readRepo(input: string, branch?: string, deps: ReadDeps = defaultDeps): Promise<RepoRead> {
  const typed = parseRepoInput(input);
  if (!typed) throw new RepoReadError("That is not a GitHub repository: write it as owner/name or paste its address.", 0);
  const repo = typed.repo;
  const asked = branch !== undefined && branch !== "" ? branch : typed.ref;
  if (asked !== undefined && !isBranchName(asked)) throw new RepoReadError("That is not a valid branch, tag or commit.", 0);
  let token: string | null;
  try {
    token = await deps.token(repo);
  } catch (err) {
    if (err instanceof GithubAppError) throw new RepoReadError(err.message, err.status);
    throw new RepoReadError("The connection to GitHub could not be used.", 0);
  }
  const info = await json(await api(deps, token, `/repos/${repo}`, "repository"), RepoInfo);
  const name = asked ?? info.default_branch;
  const tree = await json(await api(deps, token, `/repos/${repo}/git/trees/${encodeURIComponent(name)}?recursive=1`, "ref"), Tree);
  const kind = await kindOf(deps, token, repo, name, info.default_branch, branch !== undefined && branch !== "" ? undefined : typed.refKind);
  const files = tree.tree.filter((e) => e.type === "blob").map((e) => e.path);
  const sizes = new Map(tree.tree.map((e) => [e.path, e.size ?? 0]));

  const texts: Record<string, string> = {};
  await Promise.all(
    wantedFiles(files)
      .filter((path) => (sizes.get(path) ?? 0) <= MAX_FILE_BYTES)
      .map(async (path) => {
        try {
          // A connection reads through the contents API (a private repository has no other way); the public reads the raw host,
          // which does not spend the anonymous quota.
          const res =
            token === null
              ? await request(deps, token, rawFileUrl(repo, { name, kind }, path), "ref", "text/plain")
              : await api(deps, token, `/repos/${repo}/contents/${segments(path)}?ref=${encodeURIComponent(name)}`, "ref", "application/vnd.github.raw+json");
          texts[path] = await res.text();
        } catch (err) {
          // A file that cannot be read is a file the detection does without; a refusal of the whole connection is not.
          if (err instanceof RepoReadError && err.status !== 404 && err.status !== 0) throw err;
        }
      }),
  );
  return {
    repo,
    branch: kind === "branch" ? name : info.default_branch,
    defaultBranch: info.default_branch,
    ref: { name, kind },
    anonymous: token === null,
    private: info.private === true,
    snapshot: { files, texts },
    truncated: tree.truncated === true,
  };
}

/** The head of a branch: the commit to build, and when it was committed (for the lead time of the change). */
export interface Head {
  sha: string;
  committedAt?: string;
}

/**
 * The newest commit of `branch` (of the default branch when none is named), for a project that has no push webhook to say so. One
 * request. Through the connection when there is one, else as the public. Throws RepoReadError.
 */
export async function headOf(repo: string, branch: string | undefined, deps: ReadDeps = defaultDeps): Promise<Head> {
  if (parseRepoInput(repo)?.repo !== repo) throw new RepoReadError("That is not a GitHub repository.", 0);
  if (branch !== undefined && !isBranchName(branch)) throw new RepoReadError("That is not a valid branch name.", 0);
  let token: string | null;
  try {
    token = await deps.token(repo);
  } catch (err) {
    if (err instanceof GithubAppError) throw new RepoReadError(err.message, err.status);
    throw new RepoReadError("The connection to GitHub could not be used.", 0);
  }
  const commit = parseCommit(await (await api(deps, token, `/repos/${repo}/commits/${branch === undefined ? "HEAD" : encodeURIComponent(branch)}`, "head")).json().catch(() => undefined));
  if (!commit) throw unexpected();
  return { sha: commit.sha, ...(commit.date === "" ? {} : { committedAt: commit.date }) };
}
