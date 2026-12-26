import type { LogLine, LogStream, PastLog, PastLogLines } from "@/contract/types";
import { stripAnsi } from "@/lib/ansi-core";
import { splitRef } from "@/lib/image-ref-core";

// The past logs of a service: what its replaced containers wrote. Pure: the page reads the agent, this decides what it says.

/** Lines asked of one log: the newest that match. */
export const PAST_LINES = 2000;

/** What the address says: the log that is open, the text searched for, the stream kept. */
export interface PastLogSelection {
  id?: string;
  text: string;
  stream?: LogStream;
}

type Query = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) ?? "";

export function parsePastLog(query: Query): PastLogSelection {
  const id = first(query.log);
  const stream = first(query.stream);
  return {
    ...(/^\d{1,20}$/.test(id) ? { id } : {}),
    text: first(query.q).trim().slice(0, 200),
    ...(stream === "stdout" || stream === "stderr" ? { stream } : {}),
  };
}

/** `base` is the tab's address, which already has a query (`?env=`). */
export function pastLogHref(base: string, s: PastLogSelection): string {
  const extra = new URLSearchParams();
  if (s.id) extra.set("log", s.id);
  if (s.id && s.text) extra.set("q", s.text);
  if (s.id && s.stream) extra.set("stream", s.stream);
  const query = extra.toString();
  return query ? `${base}&${query}` : base;
}

/** What the container ran, short: the tag of its image, else its digest. */
export function versionLabel(log: PastLog): string {
  if (!log.version) return log.container;
  const { tag, digest } = splitRef(log.version);
  return tag ?? (digest ? `@${digest}` : log.version);
}

export interface PastRow {
  id: number;
  time: string;
  stderr: boolean;
  text: string;
}

/** A line the engine gave no time to carries the zero time: shown without one. */
export function pastRows(lines: readonly LogLine[]): PastRow[] {
  return lines.map((l, id) => ({ id, time: l.time.startsWith("0001-") ? "" : l.time, stderr: l.stream === "stderr", text: stripAnsi(l.line) }));
}

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** What the panel holds, out of what the log does. */
export function pastSummary(r: PastLogLines, s: PastLogSelection): string {
  const shown = r.lines.length;
  if (s.text || s.stream) {
    const found = `${count(r.matched, "line")} of ${r.log.lines.toLocaleString("en-US")} ${r.matched === 1 ? "matches" : "match"}`;
    return shown < r.matched ? `${found}, the newest ${shown.toLocaleString("en-US")} shown` : found;
  }
  return shown < r.matched ? `The newest ${shown.toLocaleString("en-US")} of ${count(r.matched, "line")}` : count(shown, "line");
}

/**
 * Why the list could not be read. The page has already found the service on this agent, so a 404 is not about the service: the
 * agent does not know the route.
 */
export function pastLogsProblem(status: number | undefined, message: string): { title: string; text: string } {
  if (status === 404) return { title: "This agent does not keep past logs yet", text: "Update the agent of this server: from then on, the log of every container a deployment replaces is kept." };
  return { title: "The past logs could not be read", text: message };
}
