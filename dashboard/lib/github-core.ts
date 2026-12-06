/** Pure helpers for the GitHub integration: input checks, reading the API's answers, and joining commits to deployments. */

import { z } from "zod";

const REPO = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;

/** "owner/name", or a github.com URL to it, as "owner/name"; null when it is neither. */
export function parseRepo(input: string): string | null {
  let text = input.trim();
  const url = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(text);
  if (url?.[1]) text = url[1];
  const match = REPO.exec(text);
  if (!match || match[2] === "." || match[2] === ".." || match[2]?.endsWith(".git")) return null;
  return text;
}

export function isBranchName(name: string): boolean {
  return BRANCH.test(name) && !name.includes("..") && !name.endsWith("/") && !name.endsWith(".lock");
}

const FULL_SHA = /^[0-9a-f]{40}$/;

/** A full 40-hex commit hash: the only form that is certainly a commit, not a branch or a tag that looks like one. */
export const isFullSha = (text: string): boolean => FULL_SHA.test(text);

/** What an operator typed to name a repository: the repository, and the branch, tag or commit when the text carries one. */
export interface RepoInput {
  /** "owner/name". */
  repo: string;
  /** The branch, tag or commit named after the repository, when there is one. */
  ref?: string;
  /** What the text says the ref is, when it says: a `releases/tag/` address names a tag, a `commit/` address a commit. */
  refKind?: "tag" | "commit";
}

/**
 * Reads what is typed in the repository field: `owner/name`, `owner/name@ref`, a github.com address (with or without the scheme,
 * `www.`, `.git`), an address of a branch (`/tree/<branch>`), of a commit (`/commit/<sha>`) or of a release (`/releases/tag/<tag>`),
 * or an ssh address (`git@github.com:owner/name.git`). Null for anything else, and for a ref that git or a URL would misread.
 */
export function parseRepoInput(input: string): RepoInput | null {
  const text = input.trim();
  let repoPart = text;
  let ref: string | undefined;
  let refKind: RepoInput["refKind"];

  const ssh = /^git@github\.com:(.+)$/.exec(text);
  const web = /^(?:https?:\/\/)?(?:www\.)?github\.com\/(.+)$/i.exec(text);
  if (ssh || web) {
    const path = (ssh?.[1] ?? web?.[1] ?? "").replace(/[?#].*$/, "");
    const parts = path.split("/").filter((p, i, all) => p !== "" || i < all.length - 1);
    if (parts.length < 2) return null;
    repoPart = `${parts[0]}/${parts[1]}`;
    const rest = parts.slice(2).filter((p) => p !== "");
    if (rest[0] === "tree" && rest.length > 1) ref = rest.slice(1).join("/");
    else if (rest[0] === "commit" && rest.length === 2) [ref, refKind] = [rest[1], "commit"];
    else if (rest[0] === "releases" && rest[1] === "tag" && rest.length > 2) [ref, refKind] = [rest.slice(2).join("/"), "tag"];
  } else {
    const at = text.indexOf("@");
    if (at !== -1) {
      repoPart = text.slice(0, at);
      ref = text.slice(at + 1);
      if (ref === "") return null;
    }
  }
  repoPart = repoPart.replace(/\.git$/, "");
  const repo = parseRepo(repoPart);
  if (!repo) return null;
  if (ref === undefined) return { repo };
  if (ref.includes("%")) {
    try {
      ref = decodeURIComponent(ref);
    } catch {
      return null;
    }
  }
  if (!isBranchName(ref)) return null;
  return { repo, ref, ...(refKind ? { refKind } : {}) };
}

export interface Commit {
  sha: string;
  /** The first line of the message. */
  message: string;
  author: string;
  date: string;
  url: string;
}

export type RunState = "success" | "failure" | "running" | "queued" | "cancelled" | "other";

export interface WorkflowRun {
  id: number;
  name: string;
  number: number;
  state: RunState;
  branch: string;
  sha: string;
  event: string;
  startedAt: string;
  url: string;
}

const SHA = /^[0-9a-f]{40}$/;

const CommitItem = z.object({
  sha: z.string().regex(SHA),
  html_url: z.string().optional(),
  commit: z.object({
    message: z.string(),
    author: z.object({ name: z.string().nullish(), date: z.string().nullish() }).nullish(),
  }),
  author: z.object({ login: z.string() }).nullish(),
});

const RunItem = z.object({
  id: z.number(),
  head_sha: z.string().regex(SHA),
  name: z.string().nullish(),
  display_title: z.string().nullish(),
  run_number: z.number().optional(),
  status: z.string().nullish(),
  conclusion: z.string().nullish(),
  head_branch: z.string().nullish(),
  event: z.string().optional(),
  run_started_at: z.string().nullish(),
  created_at: z.string().nullish(),
  html_url: z.string().optional(),
});

const Runs = z.object({ workflow_runs: z.array(z.unknown()) });
const RepoItem = z.object({ full_name: z.string() });

/** The entries of a list that match the schema; the rest are dropped rather than failing the whole page. */
function valid<T extends z.ZodType>(items: unknown, schema: T): z.infer<T>[] {
  if (!Array.isArray(items)) return [];
  const out: z.infer<T>[] = [];
  for (const item of items) {
    const parsed = schema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

export function parseCommits(json: unknown): Commit[] {
  return valid(json, CommitItem).map((item) => ({
    sha: item.sha,
    message: item.commit.message.split("\n", 1)[0] ?? "",
    author: item.author?.login ?? item.commit.author?.name ?? "",
    date: item.commit.author?.date ?? "",
    url: item.html_url ?? "",
  }));
}

/** What a page shows of a commit it names. */
export type CommitInfo = Pick<Commit, "message" | "author" | "date">;

/** A commit to look up: the repository and the full 40-hex hash (an abbreviated one is not a stable key). */
export interface CommitRef {
  repo: string;
  sha: string;
}

/** Where a commit's info is kept: the repository (any letter case) and the full hash. */
export const commitKey = (repo: string, sha: string): string => `${repo.toLowerCase()}@${sha}`;

/** One commit, as the single-commit endpoint answers (the same shape as an entry of the list); null when it is not what was expected. */
export function parseCommit(json: unknown): Commit | null {
  return parseCommits([json])[0] ?? null;
}

export function runState(status: string, conclusion: string): RunState {
  if (status === "queued" || status === "waiting" || status === "pending" || status === "requested") return "queued";
  if (status !== "completed") return "running";
  if (conclusion === "success") return "success";
  if (conclusion === "cancelled") return "cancelled";
  if (conclusion === "failure" || conclusion === "timed_out" || conclusion === "startup_failure") return "failure";
  return "other";
}

export function parseRuns(json: unknown): WorkflowRun[] {
  const parsed = Runs.safeParse(json);
  if (!parsed.success) return [];
  return valid(parsed.data.workflow_runs, RunItem).map((item) => ({
    id: item.id,
    name: item.name || item.display_title || "",
    number: item.run_number ?? 0,
    state: runState(item.status ?? "", item.conclusion ?? ""),
    branch: item.head_branch ?? "",
    sha: item.head_sha,
    event: item.event ?? "",
    startedAt: item.run_started_at || item.created_at || "",
    url: item.html_url ?? "",
  }));
}

const BranchItem = z.object({ name: z.string() });

/** The names of a repository's branches, in the order GitHub gives them, those that cannot be one dropped. */
export function parseBranchNames(json: unknown): string[] {
  return valid(json, BranchItem)
    .map((item) => item.name)
    .filter((name) => isBranchName(name));
}

/** The branch to start from: the default one if the repository has it, else main, master, or the first. Empty without branches. */
export function pickBranch(branches: string[], defaultBranch?: string): string {
  for (const wanted of [defaultBranch, "main", "master"]) if (wanted && branches.includes(wanted)) return wanted;
  return branches[0] ?? "";
}

export function parseRepoNames(json: unknown): string[] {
  return valid(json, RepoItem)
    .map((item) => item.full_name)
    .filter((name) => parseRepo(name) !== null);
}

/**
 * The state of the commit's CI: its runs on that commit, worst first. A failed run wins over a successful one, and an
 * unfinished one over both, so "success" means every run for the commit passed.
 */
export function commitCi(sha: string, runs: WorkflowRun[]): RunState | null {
  const states = runs.filter((r) => r.sha === sha).map((r) => r.state);
  if (states.length === 0) return null;
  for (const wanted of ["failure", "running", "queued", "cancelled", "other"] as const) {
    if (states.includes(wanted)) return wanted;
  }
  return "success";
}
