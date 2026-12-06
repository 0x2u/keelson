import type { Commit } from "@/lib/github-core";

/** One commit of the list the deploy dialog offers: what to read at a glance, and the full hash a deployment names. */
export interface CommitChoice {
  /** The full hash: what is deployed. */
  sha: string;
  /** The first 7 characters, as the pages write a commit. */
  short: string;
  /** The first line of the message. */
  message: string;
  author: string;
  /** ISO time of the commit; empty when GitHub gave none. */
  date: string;
  /** How long ago, in words, when the list was read ("3 h ago"); empty when the time did not parse. */
  age: string;
}

/** What the dialog shows of the commits of a service's branch: nothing asked yet, being read, there, or why not. */
export type CommitsState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; repo: string; branch: string; items: CommitChoice[] }
  | { status: "unavailable"; reason: string };

/** How many commits the dialog lists: enough to find yesterday's, few enough to read. */
export const COMMITS_SHOWN = 10;

export function commitChoices(commits: readonly Commit[], now: number): CommitChoice[] {
  return commits.slice(0, COMMITS_SHOWN).map((c) => ({ sha: c.sha, short: c.sha.slice(0, 7), message: c.message, author: c.author, date: c.date, age: commitAge(c.date, now) }));
}

/** "3 min ago", "2 h ago", "5 days ago", "12 Nov": how long ago a commit was made, in the words of the pages. Empty for a time that does not parse. */
export function commitAge(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 30 * 86400) {
    const days = Math.floor(s / 86400);
    return days === 1 ? "1 day ago" : `${days} days ago`;
  }
  return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: s > 300 * 86400 ? "numeric" : undefined, timeZone: "UTC" });
}

/** The one sentence that says why no list is offered, and that typing a commit still works. */
export const COMMITS_UNAVAILABLE = {
  noSource: "This project names no GitHub repository, so there is no list: paste a commit.",
  noAccess: "Keelson cannot read this repository's commits (connect GitHub, or install the App on it): paste a commit.",
  failed: "The commits could not be read from GitHub just now: paste a commit.",
} as const;
