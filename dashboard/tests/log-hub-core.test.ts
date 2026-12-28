import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogLine } from "@/contract/types";
import { KEPT_LINES, LogHub } from "@/lib/log-hub-core";

const line = (s: number, text = `line ${s}`): LogLine => ({ time: new Date(s * 1000).toISOString(), stream: "stdout", line: text });

/** An agent whose streams the test writes to and ends. */
function agent() {
  const opened: { ref: string; signal: AbortSignal; write: (...lines: LogLine[]) => void; end: () => void }[] = [];
  const open = vi.fn(async (_server: string, ref: string, signal: AbortSignal) => {
    const queue: { event: string; data: unknown }[] = [];
    let wake = () => {};
    let over = false;
    const nudge = () => wake();
    signal.addEventListener("abort", nudge);
    opened.push({ ref, signal, write: (...l) => (queue.push(...l.map((data) => ({ event: "log", data }))), nudge()), end: () => ((over = true), nudge()) });
    return (async function* () {
      for (;;) {
        while (queue.length > 0) yield queue.shift()!;
        if (over || signal.aborted) return;
        await new Promise<void>((r) => (wake = r));
      }
    })();
  });
  return { open, opened };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe("the logs followed at once", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("opens a service once for all who look, gives the last lines to who comes later, and lets go with the last", async () => {
    const { open, opened } = agent();
    const hub = new LogHub(open);
    const first: string[] = [];
    const second: string[] = [];
    const leave1 = hub.follow("s1", "shop/web@production", (l) => first.push(l.line));
    await settle();
    opened[0].write(line(1), line(2));
    await settle();
    const leave2 = hub.follow("s1", "shop/web@production", (l) => second.push(l.line));
    opened[0].write(line(3));
    await settle();
    expect(open).toHaveBeenCalledTimes(1);
    expect([first, second]).toEqual([["line 1", "line 2", "line 3"], ["line 1", "line 2", "line 3"]]);
    leave1();
    leave1();
    expect(opened[0].signal.aborted).toBe(false);
    leave2();
    expect([opened[0].signal.aborted, hub.size]).toEqual([true, 0]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("follows the visits of a service apart from its output", async () => {
    const { open } = agent();
    const hub = new LogHub(open);
    const leave = [hub.follow("s1", "shop/web@production", () => {}), hub.follow("s1", "shop/web@production", () => {}, "all")];
    await settle();
    expect(open.mock.calls.map((c) => c.at(-1))).toEqual(["output", "all"]);
    for (const l of leave) l();
  });

  it("follows the next container when one ends, without the lines already given", async () => {
    const { open, opened } = agent();
    const got: string[] = [];
    const leave = new LogHub(open).follow("s1", "shop/web@production", (l) => got.push(l.line));
    await settle();
    opened[0].write(line(1), line(2));
    opened[0].end();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(opened).toHaveLength(2);
    // The next container began to write before the one it replaces stopped.
    opened[1].write(line(1), line(2), line(1.5, "starting"), line(2, "another at the same time"), line(3));
    await settle();
    expect(got).toEqual(["line 1", "line 2", "starting", "another at the same time", "line 3"]);
    leave();
  });

  it("asks less and less often while there is no log to read", async () => {
    const open = vi.fn(async () => Promise.reject(new Error("no container")));
    const leave = new LogHub(open).follow("s1", "shop/web@production", () => {});
    await vi.advanceTimersByTimeAsync(2_000 + 4_000 + 8_000);
    expect(open).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(open.mock.calls.length).toBeLessThan(17);
    leave();
  });

  it("keeps a bounded number of lines", async () => {
    const { open, opened } = agent();
    const hub = new LogHub(open);
    const leave = hub.follow("s1", "shop/web@production", () => {});
    await settle();
    opened[0].write(...Array.from({ length: KEPT_LINES + 30 }, (_, i) => line(i)));
    await settle();
    const late: string[] = [];
    hub.follow("s1", "shop/web@production", (l) => late.push(l.line))();
    expect([late.length, late[0]]).toEqual([KEPT_LINES, "line 30"]);
    leave();
  });
});
