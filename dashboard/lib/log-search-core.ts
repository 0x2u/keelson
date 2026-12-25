import type { LogHit, LogLevel, LogSearch, PastLog } from "@/contract/types";
import { stripAnsi } from "@/lib/ansi-core";

// The search through every log of a service: the one of the container that serves and those of the containers that are gone.
// Pure: the address holds the search, the agent does it, this decides what the page says.

export const SEARCH_LINES = 500;

export const SEARCH_LEVELS = { error: "Errors", warn: "Warnings and errors" } as const satisfies Partial<Record<LogLevel, string>>;
export const SEARCH_RANGES = { "1h": "1h", "24h": "24h", "7d": "7d" } as const;
const RANGE_MS: Record<SearchRange, number> = { "1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000 };

export type SearchLevel = keyof typeof SEARCH_LEVELS;
export type SearchRange = keyof typeof SEARCH_RANGES;

export interface LogSearchSelection {
  text: string;
  level?: SearchLevel;
  range?: SearchRange;
}

type Query = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) ?? "";
const oneOf = <K extends string>(options: Record<K, unknown>, v: string): K | undefined => (Object.hasOwn(options, v) ? (v as K) : undefined);

/** The search an address asks for; undefined for none. An open past log has a search of its own. */
export function parseLogSearch(query: Query): LogSearchSelection | undefined {
  if (first(query.find) !== "all" || first(query.log)) return undefined;
  const level = oneOf(SEARCH_LEVELS, first(query.level));
  const range = oneOf(SEARCH_RANGES, first(query.range));
  return { text: first(query.q).trim().slice(0, 200), ...(level ? { level } : {}), ...(range ? { range } : {}) };
}

/** `base` is the tab's address, which already has a query (`?env=`). */
export function logSearchHref(base: string, s: LogSearchSelection): string {
  const extra = new URLSearchParams({ find: "all" });
  if (s.text) extra.set("q", s.text);
  if (s.level) extra.set("level", s.level);
  if (s.range) extra.set("range", s.range);
  return `${base}&${extra}`;
}

/** What the agent is asked. */
export function logSearchQuery(s: LogSearchSelection, now: number): { q?: string; level?: LogLevel; since?: string; limit: number } {
  return {
    limit: SEARCH_LINES,
    ...(s.text ? { q: s.text } : {}),
    ...(s.level ? { level: s.level } : {}),
    ...(s.range ? { since: new Date(now - RANGE_MS[s.range]).toISOString() } : {}),
  };
}

export interface HitRow {
  id: number;
  time: string;
  stderr: boolean;
  level?: LogLevel;
  text: string;
  /** The container that wrote it, for a service that runs several. */
  replica?: string;
}

/** Lines of one log that follow one another in the answer; `log` is absent for the container that serves. */
export interface HitGroup {
  id: string;
  log?: PastLog;
  rows: HitRow[];
}

/** The lines by the log they are in, both newest first. A past log that is no longer listed keeps its lines. */
export function hitGroups(lines: readonly LogHit[], logs: readonly PastLog[]): HitGroup[] {
  const byId = new Map(logs.map((l) => [l.id, l]));
  const groups: HitGroup[] = [];
  lines.forEach((l, id) => {
    const of = l.log ?? "";
    let group = groups.at(-1);
    if (group?.id !== of) groups.push((group = { id: of, log: byId.get(of), rows: [] }));
    group.rows.push({ id, time: l.time.startsWith("0001-") ? "" : l.time, stderr: l.stream === "stderr", ...(l.level ? { level: l.level } : {}), text: stripAnsi(l.line), ...(l.replica ? { replica: l.replica } : {}) });
  });
  return groups;
}

const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/** What was found, and whether that is everything. */
export function searchSummary(r: LogSearch): string {
  if (r.more && r.lines.length === 0) return `Nothing in ${r.logs} of ${count(r.of, "log")}: the search took too long to read them all`;
  if (r.more) return `The newest ${count(r.lines.length, "line")} found; there may be older ones`;
  return `${count(r.lines.length, "line")} in ${count(r.of, "log")}`;
}

/** Why the search failed. The page has already found the service, so a 404 says the agent does not know the route. */
export function logSearchProblem(status: number | undefined, message: string): { title: string; text: string } {
  if (status === 404) return { title: "This agent cannot search every log yet", text: "Update the agent of this server. Until then, open a past log below to search it alone." };
  return { title: "The search failed", text: message };
}
