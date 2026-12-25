import { describe, expect, it } from "vitest";
import type { DiskUsage } from "@/contract/types";
import { cleanupDone, cleanupView } from "@/lib/cleanup-core";

const disk = (cache: number, cleanup?: DiskUsage["cleanup"]): DiskUsage => ({
  images: { count: 3, unused: 2, size: 900, reclaimable: 500, largest: [] },
  containers: { count: 1, size: 0 },
  volumes: { count: 1, unused: 1, size: 100 },
  build_cache: { count: 4, size: 2048, reclaimable: cache },
  ...(cleanup ? { cleanup } : {}),
});

const image = (id: string) => ({ id, tags: [], created: "2026-12-01T00:00:00Z", size: 10 });

describe("cleanupView", () => {
  it("offers nothing to an agent that cannot clean up, whatever the disk holds", () => {
    expect(cleanupView(disk(1024))).toBeNull();
  });

  it("offers nothing when there is nothing to remove", () => {
    expect(cleanupView(disk(0, { images: [], image_bytes: 0 }))).toBeNull();
  });

  it("asks for exactly the images it showed, and for the cache only when some of it is free", () => {
    expect(cleanupView(disk(0, { images: [image("sha256:a"), image("sha256:b")], image_bytes: 20 }))).toMatchObject({ request: { images: ["sha256:a", "sha256:b"] }, images: 2, bytes: 20 });
    expect(cleanupView(disk(1024, { images: [], image_bytes: 0 }))?.request).toEqual({ build_cache: true });
  });

  it("says what went", () => {
    expect(cleanupDone({ images: 1, image_bytes: 1024, build_cache_bytes: 1024 })).toBe("Removed 1 image and freed 2.0 KiB.");
  });
});
