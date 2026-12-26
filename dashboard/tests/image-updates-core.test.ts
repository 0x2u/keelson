import { describe, expect, it } from "vitest";
import type { ImagePolicy, ImageUpdate } from "@/contract/types";
import { imagePolicyOps, listedUpdates, policyText, unlistedSummary, updateStatus } from "@/lib/image-updates-core";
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

const policy = (p: Partial<ImagePolicy> = {}): ImagePolicy => ({ project: "shop", service: "web", env: "production", policy: "patch", status: "current", ...p });

describe("what a service does with the updates of its image", () => {
  it("lists an up to date image a service follows, and does not count it twice", () => {
    const items = [image({ image: "web:1.0", policies: [policy()] }), image({ image: "db:16", policies: [policy({ policy: undefined, status: undefined })] }), image({ image: "api:2", checked_at: undefined, policies: [policy()] })];
    expect(listedUpdates(items).map((l) => [l.update.image, l.status.label])).toEqual([
      ["web:1.0", "Up to date"],
      ["api:2", "Not checked"],
    ]);
    expect(unlistedSummary(items)).toBe("1 up to date");
  });

  it.each([
    ["a later tag", policy({ status: "scheduled", version: "ghcr.io:5000/web:1.29.4@sha256:ab" }), "takes patches: 1.29.4 when its window opens"],
    ["a rebuild of the tag it runs under", policy({ policy: "digest", status: "due", version: "ghcr.io:5000/web:1.29.3@sha256:ab" }), "takes new builds: the new build within a minute"],
    ["a tag beyond its reach", policy({ status: "beyond", version: "2.0.0" }), "takes patches: 2.0.0 is further than it goes"],
    ["a failed update", policy({ status: "failed", version: "ghcr.io:5000/web:1.29.4@sha256:ab" }), "takes patches: 1.29.4 failed and is not tried again"],
    ["an update that did not get to run", policy({ status: "retry", version: "ghcr.io:5000/web:1.29.4@sha256:ab" }), "takes patches: 1.29.4 could not be fetched or checked, tried again"],
    ["a status of a later agent", policy({ status: "resting" as ImagePolicy["status"] }), "takes patches: resting"],
  ])("says %s", (_, p, want) => {
    expect(policyText(p, "ghcr.io:5000/web:1.29.3")).toBe(want);
  });

  it("writes only a policy there is", () => {
    expect(imagePolicyOps("web", "minor")).toEqual([{ op: "set", path: ["services", "web", "on", "image_update", "policy"], value: "minor" }]);
    expect(imagePolicyOps("web", "major")).toBeNull();
  });
});
