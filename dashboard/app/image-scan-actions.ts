"use server";

import type { ConfigOutcome } from "@/contract/types";
import { imageScanOps } from "@/lib/image-scan-core";
import { serverTabHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { patchServerConfig } from "@/lib/ops/server-config";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

/**
 * Turns the scan of a server's images on or off: `platform.image_scan` of its file, edited on the `baseHash` the page was shown
 * with (a file changed since is refused, not overwritten). Like any other edit of the server's file, it asks for the unlock.
 */
export async function setImageScanAction(serverId: string, baseHash: string, on: boolean): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const ops = imageScanOps(on);
  const locked = await stepUpError(stepUp.configEdit(ops), on ? "scan the images of the server" : "stop scanning the images of the server");
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => patchServerConfig(ctx, { ops, baseHash, comment: on ? "scan the images" : "stop scanning the images" }), { paths: [serverTabHref(serverId, "images")] });
}
