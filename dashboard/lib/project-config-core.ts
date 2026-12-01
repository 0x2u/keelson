import type { ConfigSource, ConfigVersion, Issue } from "@/contract/types";
import type { OpError } from "@/lib/ops/result";

// The project's file as the Configuration tab edits it: what the agent's verdict says, what a refused save means and what to
// offer next, and the history of versions. Pure.

export interface IssueCounts {
  errors: number;
  warnings: number;
}

export function countIssues(issues: readonly Issue[]): IssueCounts {
  const errors = issues.filter((i) => i.severity === "error").length;
  return { errors, warnings: issues.length - errors };
}

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** One line for the verdict: "No problems found", "2 errors, 1 warning". */
export function issueSummary(c: IssueCounts): string {
  if (c.errors === 0 && c.warnings === 0) return "No problems found";
  return [c.errors > 0 ? plural(c.errors, "error") : "", c.warnings > 0 ? plural(c.warnings, "warning") : ""].filter(Boolean).join(", ");
}

/** Errors first, then by line: how the list under the editor reads. */
export function orderedIssues(issues: readonly Issue[]): Issue[] {
  return [...issues].sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error") || (a.line ?? 0) - (b.line ?? 0));
}

/** The issues that point at a line of the text, for the editor's markers (a 0 or absent line is "not known"). */
export const markedIssues = (issues: readonly Issue[]): Issue[] => issues.filter((i) => (i.line ?? 0) >= 1);

/** What a refused save is, and so what the operator is offered next. */
export type SaveRefusal =
  /** The file changed under the editor: reload (losing the draft) or keep the draft and save over it with the new hash. */
  | { kind: "changed"; hash: string }
  /** Warnings that need to be acknowledged: save again with force after reading them. */
  | { kind: "acknowledge"; issues: Issue[] }
  /** The document is refused: fix the lines. */
  | { kind: "invalid"; issues: Issue[] }
  | { kind: "other"; message: string };

export function refusalOf(error: Pick<OpError, "code" | "message" | "issues" | "hash">): SaveRefusal {
  if (error.code === "changed" && error.hash) return { kind: "changed", hash: error.hash };
  if (error.code === "conflict" && error.issues.length > 0) return { kind: "acknowledge", issues: error.issues };
  if (error.code === "invalid" && error.issues.length > 0) return { kind: "invalid", issues: error.issues };
  return { kind: "other", message: error.message };
}

const SOURCES: Record<ConfigSource, string> = { startup: "Agent start", api: "Dashboard or API", file: "File edited on the server", restore: "Restore" };

export const sourceLabel = (s: ConfigSource): string => SOURCES[s] ?? s;

export interface VersionRow {
  id: number;
  at: string;
  source: string;
  actor?: string;
  comment?: string;
  /** This is the file in force now. */
  current: boolean;
}

/** The history, newest first, with the version whose hash is the file's now marked. */
export function versionRows(versions: readonly ConfigVersion[], currentHash: string): VersionRow[] {
  const sorted = [...versions].sort((a, b) => b.id - a.id);
  const current = sorted.find((v) => v.hash === currentHash)?.id;
  return sorted.map((v) => ({ id: v.id, at: v.at, source: sourceLabel(v.source), ...(v.actor ? { actor: v.actor } : {}), ...(v.comment ? { comment: v.comment } : {}), current: v.id === current }));
}

/** What a save that went through says. */
export function savedText(o: { unchanged: boolean; version: number; warnings: number }): string {
  if (o.unchanged) return "Nothing changed: the file is as it was.";
  return o.warnings > 0 ? `Saved as version ${o.version}, with ${plural(o.warnings, "warning")}.` : `Saved as version ${o.version}.`;
}

/** Where the file's own state stands: in force, refused (the agent keeps running the last good one), or waiting to be applied. */
export type FileState = { kind: "in_force" } | { kind: "refused"; error: string } | { kind: "applying" };

export function fileState(doc: { hash: string; applied_hash: string; error?: string }): FileState {
  if (doc.error) return { kind: "refused", error: doc.error };
  return doc.hash === doc.applied_hash ? { kind: "in_force" } : { kind: "applying" };
}
