import { describe, expect, it } from "vitest";
import type { ImageUpdate } from "@/contract/types";
import { listedUpdates, unlistedSummary, updateStatus } from "@/lib/image-updates-core";
import { IMAGE_UPDATES } from "@/lib/status-core";

const image = (u: Partial<ImageUpdate> = {}): ImageUpdate => ({ id: "a".repeat(64), image: "web:v1", used_by: [], checked_at: "2026-12-24T22:00:00Z", rebuilt: false, ...u });

describe("what an image is offered", () => {
  it.each([
    ["nothing", image(), undefined],
    ["a later version, and a new build", image({ newer: "v2", rebuilt: true }), IMAGE_UPDATES.newer],
    ["a new build known from before a check that failed", image({ rebuilt: true, error: "no" }), IMAGE_UPDATES.rebuilt],
    ["a check that failed", image({ error: "no", major: "v2" }), IMAGE_UPDATES.failed],
    ["only a later major version", image({ major: "v2" }), IMAGE_UPDATES.major],
    ["an image no registry shows", image({ untracked: "unlisted" }), undefined],
  ])("%s", (_, u, want) => {
    expect(updateStatus(u)).toBe(want);
  });

  it("lists what to take first", () => {
    const items = [image({ image: "d", major: "2" }), image({ image: "c", rebuilt: true }), image({ image: "b" }), image({ image: "a", newer: "1.1" })];
    expect(listedUpdates(items).map((l) => l.update.image)).toEqual(["a", "c", "d"]);
  });
});

it("says what became of every image that is not listed", () => {
  expect(unlistedSummary([image({ newer: "v2" })])).toBe("");
  expect(unlistedSummary([image(), image({ checked_at: undefined }), image({ checked_at: undefined, untracked: "pinned" }), image({ untracked: "unlisted" }), image({ rebuilt: true })])).toBe(
    "1 up to date, 1 not checked yet, 1 run by digest, which no update moves, 1 that no registry shows (built here, or private)",
  );
});
