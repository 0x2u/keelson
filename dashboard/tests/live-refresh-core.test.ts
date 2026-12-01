import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Coalescer, ago, changeMatches } from "@/lib/live-refresh-core";

describe("which changes a page cares about", () => {
  const change = { serverId: "s1", slices: ["services" as const] };
  it("takes any change when the page names nothing", () => {
    expect(changeMatches(change, {})).toBe(true);
  });
  it("narrows by server and by the parts it shows", () => {
    expect(changeMatches(change, { servers: ["s1"] })).toBe(true);
    expect(changeMatches(change, { servers: ["s2"] })).toBe(false);
    expect(changeMatches(change, { slices: ["services", "projects"] })).toBe(true);
    expect(changeMatches(change, { slices: ["system"] })).toBe(false);
    expect(changeMatches(change, { servers: ["s1"], slices: ["system"] })).toBe(false);
  });
});

describe("one refresh for a burst of changes", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs once, after the pause that follows the first change", () => {
    const run = vi.fn();
    const c = new Coalescer(run, 250, 1000, () => Date.now());
    c.poke();
    c.poke();
    c.poke();
    vi.advanceTimersByTime(249);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("never runs more often than its minimum interval", () => {
    const run = vi.fn();
    const c = new Coalescer(run, 250, 1000, () => Date.now());
    c.poke();
    vi.advanceTimersByTime(250);
    c.poke();
    vi.advanceTimersByTime(999);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("can be cancelled", () => {
    const run = vi.fn();
    const c = new Coalescer(run);
    c.poke();
    c.cancel();
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("how old the page is", () => {
  it("says it in one unit", () => {
    expect([2000, 12_000, 200_000, 7_300_000].map(ago)).toEqual(["just now", "12 s ago", "3 min ago", "2 h ago"]);
  });
});
