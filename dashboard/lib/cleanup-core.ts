import type { CleanupRequest, CleanupResult, DiskUsage } from "@/contract/types";
import { formatBytes } from "@/lib/format";

// What a clean up of a server's disk would remove, from the agent's own plan: the images it built that nothing needs, and
// the build cache no build holds. Pure.

export interface CleanupView {
  /** What to ask the agent for: exactly what was shown. */
  request: CleanupRequest;
  images: number;
  /** At least what it frees: images share layers, so removing them all can free more. */
  bytes: number;
  /** One line per kind of thing that goes. */
  goes: string[];
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What a clean up would do; null when there is nothing to remove, or the agent is too old to say. */
export function cleanupView(disk: DiskUsage): CleanupView | null {
  const plan = disk.cleanup;
  if (!plan) return null;
  const images = plan.images ?? [];
  const cache = disk.build_cache.reclaimable;
  if (images.length === 0 && cache === 0) return null;
  const goes: string[] = [];
  if (images.length > 0) goes.push(`${plural(images.length, "image")} Keelson built that nothing needs (${formatBytes(plan.image_bytes)})`);
  if (cache > 0) goes.push(`Build cache not in use (${formatBytes(cache)}), also that of builds made by hand: the next builds are slower`);
  return {
    request: { ...(images.length > 0 ? { images: images.map((i) => i.id) } : {}), ...(cache > 0 ? { build_cache: true } : {}) },
    images: images.length,
    bytes: plan.image_bytes + cache,
    goes,
  };
}

/** What a clean up did, in a sentence; `error` is what it could not remove. */
export function cleanupDone(result: CleanupResult): string {
  return `Removed ${plural(result.images, "image")} and freed ${formatBytes(result.image_bytes + result.build_cache_bytes)}.`;
}
