import { describe, expect, it } from "vitest";
import type { ReplicasView, ReplicaState } from "@/contract/types";
import { parseReplica, replicaLabel, replicaNumber, replicasSummary } from "@/lib/replicas-core";

const ID = "shop-web-09bf6ddc3a1a45f6";
const view = (wanted: number, ...states: ReplicaState[]): ReplicasView => ({ wanted, items: states.map((state, i) => ({ container: i === 0 ? ID : `${ID}-${i + 1}`, state })) });

describe("the number of a replica", () => {
  it("is read from the name the agent gives its container", () => {
    expect([ID, `${ID}-2`, `${ID}-12`].map(replicaNumber)).toEqual([1, 2, 12]);
  });

  it("is not made up for another name", () => {
    expect(replicaNumber("legacy-2")).toBeUndefined();
    expect(replicaLabel("legacy-2")).toBe("legacy-2");
  });
});

describe("the replica an address names", () => {
  it("is the container of that number, and all of them for anything else", () => {
    const r = view(2, "serving", "stopped");
    expect(parseReplica("2", r)).toBe(`${ID}-2`);
    expect(parseReplica(["1", "2"], r)).toBe(ID);
    for (const v of ["3", "", undefined, "x&tail=9"]) expect(parseReplica(v, r)).toBeUndefined();
    expect(parseReplica("1", undefined)).toBeUndefined();
  });
});

describe("the sentence about the replicas", () => {
  it("counts those that serve, and says what the next deployment changes", () => {
    expect(replicasSummary(view(3, "serving", "serving", "serving"))).toBe("All 3 serve");
    expect(replicasSummary(view(3, "serving", "failing", "stopped"))).toBe("1 of 3 serve");
    expect(replicasSummary(view(4, "serving", "serving"))).toBe("All 2 serve · the next deployment makes 4");
    expect(replicasSummary(view(1, "serving", "serving"))).toBe("All 2 serve · the next deployment makes one");
    expect(replicasSummary(view(3))).toBe("None runs");
  });
});
