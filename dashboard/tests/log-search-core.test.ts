import { describe, expect, it } from "vitest";
import type { LogHit, PastLog } from "@/contract/types";
import { hitGroups, logSearchHref, logSearchProblem, logSearchQuery, parseLogSearch, searchSummary } from "@/lib/log-search-core";

const base = "/projects/shop/services/web/logs?env=production";
const query = (href: string) => Object.fromEntries(new URL(href, "http://x").searchParams);

describe("the search an address names", () => {
  it("reads back what it wrote", () => {
    const s = { text: "a&b = 50% é", level: "error" as const, range: "24h" as const };
    expect(parseLogSearch(query(logSearchHref(base, s)))).toEqual(s);
    expect(parseLogSearch(query(logSearchHref(base, { text: "" })))).toEqual({ text: "" });
    expect(query(logSearchHref(base, s)).env).toBe("production");
  });

  it("is none without its mark, or with a past log open, and takes no unknown filter", () => {
    expect(parseLogSearch({ q: "x" })).toBeUndefined();
    expect(parseLogSearch({ find: "all", log: "17", q: "x" })).toBeUndefined();
    expect(parseLogSearch({ find: "all", level: "toString", range: "9y", q: " x " })).toEqual({ text: "x" });
  });

  it("asks the agent for a period that ends now", () => {
    expect(logSearchQuery({ text: "x", range: "1h" }, Date.parse("2026-12-20T10:00:00Z"))).toEqual({ limit: 500, q: "x", since: "2026-12-20T09:00:00.000Z" });
  });
});

describe("what a search found", () => {
  const hit = (line: string, log?: string): LogHit => ({ time: "2026-12-20T10:00:00Z", stream: "stdout", line, level: "error", ...(log ? { log } : {}) });

  it("puts the lines under the log each is in", () => {
    const past = { id: "7", container: "web-1" } as PastLog;
    const groups = hitGroups([hit("\u001b[31ma\u001b[0m"), hit("b"), hit("c", "7"), hit("d", "6")], [past]);
    expect(groups.map((g) => [g.id, g.log?.container, g.rows.map((r) => r.text)])).toEqual([
      ["", undefined, ["a", "b"]],
      ["7", "web-1", ["c"]],
      ["6", undefined, ["d"]],
    ]);
    expect(groups.flatMap((g) => g.rows.map((r) => r.id))).toEqual([0, 1, 2, 3]);
  });

  it("says whether that is everything", () => {
    const lines = [hit("a")];
    expect(searchSummary({ lines, logs: 3, of: 3, more: false })).toBe("1 line in 3 logs");
    expect(searchSummary({ lines, logs: 1, of: 3, more: true })).toBe("The newest 1 line found; there may be older ones");
    expect(searchSummary({ lines: [], logs: 1, of: 3, more: true })).toMatch(/^Nothing in 1 of 3 logs/);
    expect(logSearchProblem(404, "").title).toMatch(/cannot search/);
  });
});
