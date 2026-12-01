import type { FleetChange, Slice } from "@/lib/fleet-cache-core";

// How a page keeps itself current: it hears what changed (lib/fleet-cache's stream, through the browser's one connection)
// and re-renders its server components when the change is about what it shows. No polling.

/** What a page shows: any change when absent. */
export interface RefreshFilter {
  servers?: readonly string[];
  slices?: readonly Slice[];
}

/** Whether a change concerns a page that shows these servers and these parts. */
export function changeMatches(change: FleetChange, filter: RefreshFilter): boolean {
  if (filter.servers && !filter.servers.includes(change.serverId)) return false;
  return !filter.slices || change.slices.some((s) => filter.slices?.includes(s));
}

/** A burst of changes costs one refresh: it runs `delayMs` after the last change, and never more often than `everyMs`. */
export class Coalescer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private last = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly run: () => void,
    private readonly delayMs = 250,
    private readonly everyMs = 1_000,
    private readonly now: () => number = Date.now,
  ) {}

  poke(): void {
    if (this.timer !== undefined) return;
    const wait = Math.max(this.delayMs, this.last + this.everyMs - this.now());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.last = this.now();
      this.run();
    }, wait);
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}

/** "just now", "12 s ago", "3 min ago", "2 h ago". */
export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`;
}
