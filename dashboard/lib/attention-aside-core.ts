import { severityRank, type AttentionItem, type Severity } from "@/lib/attention-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";

// Putting an item of "Needs attention" aside: known, being dealt with, or not worth a look. It is a mark on the item, kept by
// the dashboard: what is wrong stays wrong on its own page, and the alerts the agents send do not change. A mark never hides
// something new: an item that got worse shows again, whatever was chosen.

/** How long an item stays aside: until it changes (it happens again, or ends), or for a time, whatever it does. */
export const ASIDE_FOR = ["change", "day", "week", "month"] as const;
export type AsideFor = (typeof ASIDE_FOR)[number];

export const ASIDE_LABELS: Record<AsideFor, string> = { change: "Until it changes", day: "For a day", week: "For a week", month: "For 30 days" };

const DAY_MS = 24 * 3600_000;
const LASTS_MS: Record<Exclude<AsideFor, "change">, number> = { day: DAY_MS, week: 7 * DAY_MS, month: 30 * DAY_MS };

export const isAsideFor = (v: unknown): v is AsideFor => ASIDE_FOR.includes(v as AsideFor);

/** An item put aside, as it was at that moment. */
export interface AsideMark {
  itemId: string;
  severity: Severity;
  since: string | null;
  /** When it shows again (milliseconds); null = when it changes. */
  until: number | null;
}

export function markOf(item: AttentionItem, how: AsideFor, now: number): AsideMark {
  return { itemId: item.id, severity: item.severity, since: item.since, until: how === "change" ? null : now + LASTS_MS[how] };
}

/** Whether the mark still covers the item: it is not worse, and either the time is not over or it is the same occurrence. */
function covers(mark: AsideMark, item: AttentionItem, now: number): boolean {
  if (severityRank(item.severity) > severityRank(mark.severity)) return false;
  return mark.until === null ? mark.since === item.since : now < mark.until;
}

export interface Attention {
  /** What needs a look: what the verdicts count. */
  items: AttentionItem[];
  /** What was put aside and is still so, with when it comes back (null = when it changes). */
  aside: AsideItem[];
}

export interface AsideItem {
  item: AttentionItem;
  until: number | null;
}

/** Splits the items on the marks, keeping their order. */
export function splitAside(items: readonly AttentionItem[], marks: readonly AsideMark[], now: number): Attention {
  const byId = new Map(marks.map((m) => [m.itemId, m]));
  const out: Attention = { items: [], aside: [] };
  for (const item of items) {
    const mark = byId.get(item.id);
    if (mark && covers(mark, item, now)) out.aside.push({ item, until: mark.until });
    else out.items.push(item);
  }
  return out;
}

/**
 * The marks that have done their job: their time is over, or they waited for a change and it came. A server that does not
 * answer hides its own items, so nothing is concluded from their absence.
 */
export function spentMarks(marks: readonly AsideMark[], items: readonly AttentionItem[], snapshots: readonly ServerSnapshot[], now: number): string[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const silent = snapshots.filter((s) => s.reach !== "up").map((s) => `${s.server.id}:`);
  return marks
    .filter((m) => {
      if (m.until !== null) return now >= m.until;
      const item = byId.get(m.itemId);
      return item ? !covers(m, item, now) : !silent.some((prefix) => m.itemId.startsWith(prefix));
    })
    .map((m) => m.itemId);
}
