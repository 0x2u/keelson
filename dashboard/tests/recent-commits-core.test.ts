import { describe, expect, it } from "vitest";
import type { Commit } from "@/lib/github-core";
import { COMMITS_SHOWN, commitAge, commitChoices } from "@/lib/recent-commits-core";

const commit = (n: number): Commit => ({ sha: `${String(n).padStart(2, "0")}${"a".repeat(38)}`, message: `change ${n}`, author: "Ada", date: "2026-12-05T10:00:00Z", url: "" });

describe("commitChoices", () => {
  it("keeps the newest ones, in order, with the 7-character hash the pages use", () => {
    const choices = commitChoices(Array.from({ length: 25 }, (_, i) => commit(i)), Date.parse("2026-12-05T13:00:00Z"));
    expect(choices).toHaveLength(COMMITS_SHOWN);
    expect(choices[0]).toMatchObject({ short: "00aaaaa", sha: commit(0).sha, message: "change 0", author: "Ada", age: "3 h ago" });
    expect(choices.at(-1)?.short).toBe("09aaaaa");
  });
});

describe("commitAge", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  it.each([
    [10_000, "just now"],
    [5 * 60_000, "5 min ago"],
    [3 * 3_600_000, "3 h ago"],
    [86_400_000, "1 day ago"],
    [9 * 86_400_000, "9 days ago"],
  ])("says %i ms ago as %s", (ms, text) => expect(commitAge(ago(ms), now)).toBe(text));
  it("gives a date once it is a month old, and the year only when it is not this one", () => {
    expect(commitAge("2026-10-02T08:00:00Z", now)).toBe("2 Oct");
    expect(commitAge("2025-02-14T08:00:00Z", now)).toBe("14 Feb 2025");
  });
  it("says nothing of a time that does not parse, and never of the future as negative", () => {
    expect(commitAge("", now)).toBe("");
    expect(commitAge(new Date(now + 60_000).toISOString(), now)).toBe("just now");
  });
});
