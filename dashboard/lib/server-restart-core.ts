import type { ServerRestart } from "@/contract/types";
import type { StatusView } from "@/lib/status-core";

// Restarting a server: what the System tab says about the one that is planned or under way, and the time an operator picks.
// The agent holds the plan and does the work (agent/internal/restart); nothing here runs at that time.

/** One look every few seconds while it goes on. */
export const RESTART_POLL_MS = 3000;
/** The agent's bound (restart.MaxAhead). */
const MAX_AHEAD_MS = 31 * 24 * 60 * 60 * 1000;

/** The machine is about to go down, down, or coming back: the page follows it. */
export const restartUnderWay = (r: ServerRestart): boolean => r.state === "preparing" || r.state === "restarting" || r.state === "checking";

/** The page looks again by itself: while it goes on, and once the time planned has come. */
export const followRestart = (r: ServerRestart, now: number): boolean => restartUnderWay(r) || (r.state === "scheduled" && r.at !== undefined && Date.parse(r.at) <= now);

export function restartView(r: ServerRestart): StatusView | null {
  switch (r.state) {
    case "idle":
      return null;
    case "scheduled":
      return { tone: "info", label: "Planned" };
    case "preparing":
      return { tone: "info", label: "Preparing", live: true };
    case "restarting":
      return { tone: "warning", label: "Restarting", live: true };
    case "checking":
      return { tone: "info", label: "Checking", live: true };
    case "done":
      return { tone: "success", label: "Restarted" };
    case "failed":
      return { tone: r.missing?.length ? "danger" : "warning", label: "Failed" };
    case "cancelled":
      return { tone: "muted", label: "Cancelled" };
  }
}

const two = (n: number) => String(n).padStart(2, "0");

/** A time as `<input type="datetime-local">` holds it: the reader's own clock, to the minute. */
export const toLocalInput = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;

/** The next 4 in the morning, where the reader is. */
export function nextNight(now: Date): Date {
  const at = new Date(now);
  at.setHours(4, 0, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return at;
}

/** The instant typed in the field, or why it is refused. */
export function parsePlanned(value: string, now: Date): { at: string } | { error: string } {
  const at = new Date(value);
  if (value === "" || Number.isNaN(at.getTime())) return { error: "Choose a date and a time." };
  if (at <= now) return { error: "This time has passed." };
  if (at.getTime() - now.getTime() > MAX_AHEAD_MS) return { error: "Choose a time within 31 days." };
  return { at: at.toISOString() };
}
