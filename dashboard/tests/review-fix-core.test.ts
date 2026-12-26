import { describe, expect, it } from "vitest";
import { reviewFix } from "@/lib/review-fix-core";

describe("the buttons of the review", () => {
  it("asks for the rehearsal of the commands that said nothing, at their place in the file", () => {
    const doc = {
      services: {
        web: {
          before_activate: [
            { name: "backup", backup: "db" },
            { name: "migrate", run: { command: ["m"] } },
            { name: "seed", rehearse: false, run: { command: ["s"] } },
            { name: "tool", run: { image: { build: "tools" } } },
          ],
        },
      },
    };
    expect(reviewFix("migration-not-rehearsed")?.ops(doc, "web")).toEqual([{ op: "set", path: ["services", "web", "before_activate", 1, "rehearse"], value: true }]);
    expect(reviewFix("migration-not-rehearsed")?.ops(doc, "gone")).toEqual([]);
    expect(reviewFix("migration-not-rehearsed")?.ops({}, "web")).toEqual([]);
  });

  it("has none for an advice only the operator can weigh", () => {
    expect(reviewFix("no-limits")).toBeUndefined();
    expect(reviewFix("toString")).toBeUndefined();
  });
});
