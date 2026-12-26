import { describe, expect, it } from "vitest";
import type { PastLogLines } from "@/contract/types";
import { parsePastLog, pastLogHref, pastLogsProblem, pastRows, pastSummary } from "@/lib/past-logs-core";

const base = "/projects/shop/services/web/logs?env=production";

describe("the past log an address names", () => {
  it("reads back what it wrote", () => {
    const s = { id: "1797588000123", text: "a&b = 50% é", stream: "stderr" as const };
    const href = pastLogHref(base, s);
    expect(parsePastLog(Object.fromEntries(new URL(href, "http://x").searchParams))).toEqual(s);
    expect(new URL(href, "http://x").searchParams.get("env")).toBe("production");
  });

  it("takes nothing that is not a log or a stream", () => {
    expect(parsePastLog({ log: "../secrets", stream: "stdin", q: ["  x ", "y"] })).toEqual({ text: "x" });
    expect(pastLogHref(base, { text: "x", stream: "stdout" })).toBe(base);
  });
});

describe("the lines of a past log", () => {
  it("shows them plain, and no time where the engine gave none", () => {
    const rows = pastRows([
      { time: "2026-12-20T10:00:00Z", stream: "stderr", line: "\u001b[31mred\u001b[0m" },
      { time: "0001-01-01T00:00:00Z", stream: "stdout", line: "no time" },
    ]);
    expect(rows).toEqual([
      { id: 0, time: "2026-12-20T10:00:00Z", stderr: true, text: "red" },
      { id: 1, time: "", stderr: false, text: "no time" },
    ]);
  });

  it("says when what is shown is not everything", () => {
    const result = (shown: number, matched: number, lines: number) => ({ lines: Array(shown).fill(null), matched, log: { lines } }) as unknown as PastLogLines;
    expect(pastSummary(result(1, 1, 1), { text: "" })).toBe("1 line");
    expect(pastSummary(result(2000, 12345, 12345), { text: "" })).toBe("The newest 2,000 of 12,345 lines");
    expect(pastSummary(result(1, 1, 500), { text: "x" })).toBe("1 line of 500 matches");
    expect(pastSummary(result(2000, 3000, 12345), { text: "", stream: "stderr" })).toBe("3,000 lines of 12,345 match, the newest 2,000 shown");
  });
});

it("tells an agent that is too old from one that fails", () => {
  expect(pastLogsProblem(404, "not found").text).toContain("Update the agent");
  expect(pastLogsProblem(502, "the agent does not answer").text).toBe("the agent does not answer");
});
