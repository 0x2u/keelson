import { describe, expect, it } from "vitest";
import { humanise, triggerLabel } from "@/lib/labels-core";

describe("triggerLabel", () => {
  it("never shows a raw code for the triggers the agent sets", () => {
    expect(triggerLabel("api")).toBe("Dashboard or API");
    expect(triggerLabel("preview")).toBe("Pull request preview");
    expect(triggerLabel("promotion")).toBe("Promote");
    expect(triggerLabel("rollback")).toBe("Roll back");
    expect(triggerLabel("push")).toBe("Push to the branch");
    expect(triggerLabel("retry")).toBe("Retry");
    expect(triggerLabel("api")).toBe("Dashboard or API");
    expect(triggerLabel("schedule")).toBe("Schedule");
    expect(triggerLabel("manual")).toBe("Run now");
  });
  it("makes a readable label from a code it does not know", () => {
    expect(triggerLabel("post_merge")).toBe("Post merge");
    expect(humanise("a.b-c")).toBe("A b c");
  });
});
