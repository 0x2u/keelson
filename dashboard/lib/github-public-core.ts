// Reading a GitHub repository without any credential (a public one) and saying why it could not be read. Pure.

/** What GitHub is asked: `authenticated` is whether a token goes with the request. */
export interface ReadFailure {
  status: number;
  authenticated: boolean;
  /** What is being read: the repository itself, the branch, tag or commit asked for in it, or the head of the branch a project follows (which may have been deleted since). */
  subject: "repository" | "ref" | "head";
  /** The response's `x-ratelimit-remaining`, `x-ratelimit-reset` (epoch seconds) and `retry-after` (seconds) headers. */
  remaining?: string | null;
  reset?: string | null;
  retryAfter?: string | null;
  now: number;
}

/** "in 12 minutes", "in 1 minute", "in under a minute"; "later" when GitHub did not say. */
export function waitText(f: Pick<ReadFailure, "reset" | "retryAfter" | "now">): string {
  const retry = Number(f.retryAfter);
  const reset = Number(f.reset);
  const seconds = f.retryAfter && Number.isFinite(retry) ? retry : f.reset && Number.isFinite(reset) ? reset - f.now / 1000 : null;
  if (seconds === null) return "later";
  const minutes = Math.ceil(seconds / 60);
  if (minutes <= 1) return "in a minute";
  return `in ${minutes} minutes`;
}

/**
 * One sentence that says what happened and what to do. For an anonymous read: a repository that is not there is "private or
 * does not exist" (GitHub answers the same for both), the hourly limit says when it resets, and the way out is always to
 * connect GitHub. For a read through a connection the messages stay the ones of the connected path.
 */
export function readFailureMessage(f: ReadFailure): string | null {
  if (!f.authenticated) {
    if (f.status === 404) {
      if (f.subject === "head") return "This repository or branch is private or does not exist any more. Connect GitHub to use a private repository.";
      return f.subject === "repository" ? "This repository is private or does not exist. Connect GitHub to use a private repository." : "That branch, tag or commit does not exist in this repository.";
    }
    if (f.status === 429 || (f.status === 403 && (f.remaining === "0" || f.retryAfter))) {
      return `GitHub allows only 60 anonymous requests an hour from this server and they are used up: try again ${waitText(f)}, or connect GitHub to lift the limit.`;
    }
    if (f.status === 403 || f.status === 451) return "GitHub does not let this server read this repository without a connection. Connect GitHub to use it.";
    return null;
  }
  if (f.status === 404 && f.subject === "head") return "The connection cannot see this repository or branch: it may have been deleted, or the connection lost access to it.";
  if (f.status === 404 && f.subject === "ref") return "That branch, tag or commit does not exist in this repository.";
  return null;
}

/** The URL of a file of a public repository that does not count against the API quota. `ref` is what the tree was read at. */
export function rawFileUrl(repo: string, ref: { name: string; kind: "branch" | "tag" | "commit" }, path: string): string {
  const seg = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  const at = ref.kind === "commit" ? ref.name : `refs/${ref.kind === "tag" ? "tags" : "heads"}/${seg(ref.name)}`;
  return `https://raw.githubusercontent.com/${repo}/${at}/${seg(path)}`;
}
