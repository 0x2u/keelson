import { describe, expect, it } from "vitest";
import { ACCENTS, parseAppearance } from "@/lib/appearance-core";

describe("the appearance cookies", () => {
  it("keep every accent that is offered", () => {
    for (const { id } of ACCENTS) expect(parseAppearance(id, undefined).accent).toBe(id);
  });

  it("fall back to the default when they are absent or not ours", () => {
    expect(parseAppearance(undefined, undefined)).toEqual({ accent: "blue", backdrop: true });
    expect(parseAppearance('"><script>', "nope")).toEqual({ accent: "blue", backdrop: true });
    expect(parseAppearance("pink", "off")).toEqual({ accent: "pink", backdrop: false });
  });
});
