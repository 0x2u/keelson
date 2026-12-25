import type { CleanupRequest, CleanupResult } from "@/contract/types";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { fromError, invalid, ok, type OpResult } from "@/lib/ops/result";

// Freeing the disk of a server: images the agent built that nothing needs, and the build cache. The agent decides what may
// go (it never touches a volume, nor an image it did not build); this only asks. Like a deployment, it needs `deploy`.

const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;

export async function cleanUpDisk(ctx: OpsContext, input: CleanupRequest): Promise<OpResult<CleanupResult>> {
  return audited(
    ctx,
    "system_cleanup",
    "the disk",
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      const images = input.images ?? [];
      if (images.some((id) => !IMAGE_ID.test(id))) return invalid("images", "That is not an image's id.");
      if (images.length === 0 && !input.build_cache) return invalid("images", "There is nothing to clean up.");
      try {
        return ok(await ctx.agent.send("POST /v2/system/cleanup", { body: { ...(images.length > 0 ? { images } : {}), ...(input.build_cache ? { build_cache: true } : {}) } }));
      } catch (err) {
        return fromError(err);
      }
    },
    (r) => `(${r.images} images, ${r.image_bytes + r.build_cache_bytes} bytes)`,
  );
}
