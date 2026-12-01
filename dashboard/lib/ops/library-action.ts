import "server-only";
import { revalidatePath } from "next/cache";
import { libraryContext } from "@/lib/connections";
import { refreshServer } from "@/lib/fleet-cache";
import type { LibraryContext } from "@/lib/ops/connections";
import { outcome, type ActionOutcome } from "@/lib/ops/outcome";
import type { OpResult } from "@/lib/ops/result";

/**
 * Runs an operation on the library for the signed-in operator and answers the browser. What it did to the servers is read
 * again (their connections) so that the page that re-renders shows the state after the pushes, not before; the pages that show
 * connections are revalidated. The caller has already checked the session and the unlock.
 */
export async function runLibraryOp<T>(run: (ctx: LibraryContext) => Promise<OpResult<T>>, paths: readonly string[] = []): Promise<ActionOutcome<T>> {
  const ctx = await libraryContext();
  const result = await run(ctx);
  if (result.ok) {
    await Promise.all(ctx.servers.map((s) => refreshServer(s.id, [{ kind: "connections" }, { kind: "info" }])));
    for (const path of ["/settings/connections", ...paths]) revalidatePath(path, "layout");
  }
  return outcome(result);
}
