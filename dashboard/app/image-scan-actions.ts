"use server";

import type { ConfigOutcome, Op } from "@/contract/types";
import { imageScanOps } from "@/lib/image-scan-core";
import { imagePolicyOps, imageUpdatesOps } from "@/lib/image-updates-core";
import { serverTabHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { patchConfig } from "@/lib/ops/config";
import { patchServerConfig } from "@/lib/ops/server-config";
import { projectDocument } from "@/lib/project-pipeline-data";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// The first two edit the server's file on the `baseHash` the page was shown with (a file changed since is refused, not overwritten). Like
// any other edit of that file, they ask for the unlock.

const edit = (serverId: string, baseHash: string, ops: Op[], comment: string): Promise<ActionOutcome<ConfigOutcome>> =>
  runOp(serverId, (ctx) => patchServerConfig(ctx, { ops, baseHash, comment }), { paths: [serverTabHref(serverId, "images")] });

/** Turns the scan of a server's images on or off: `platform.image_scan` of its file. */
export async function setImageScanAction(serverId: string, baseHash: string, on: boolean): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const ops = imageScanOps(on);
  const what = on ? "scan the images" : "stop scanning the images";
  const locked = await stepUpError(stepUp.configEdit(ops), `${what} of the server`);
  if (locked) return refusal(locked);
  return edit(serverId, baseHash, ops, what);
}

/** Turns the search for updates of a server's images on or off: `platform.image_updates` of its file. */
export async function setImageUpdatesAction(serverId: string, baseHash: string, on: boolean): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const ops = imageUpdatesOps(on);
  const what = on ? "look for updates of the images" : "stop looking for updates of the images";
  const locked = await stepUpError(stepUp.configEdit(ops), `${what} of the server`);
  if (locked) return refusal(locked);
  return edit(serverId, baseHash, ops, what);
}

/**
 * Has a service take the updates of its image: `services.<name>.on.image_update` of its project's file. The file is read
 * here, so the edit goes onto what it says now.
 */
export async function setImagePolicyAction(serverId: string, project: string, service: string, policy: string): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const ops = imagePolicyOps(service, policy);
  if (!ops) return refusal("Pick how far an update may go.", "invalid");
  const what = `have ${service} update its image by itself`;
  const locked = await stepUpError(stepUp.configEdit(ops), `${what} in ${project}`);
  if (locked) return refusal(locked);
  const file = await projectDocument(serverId, project);
  if (!file) return refusal(`The file of ${project} could not be read.`);
  return runOp(serverId, (ctx) => patchConfig(ctx, { project, ops, baseHash: file.hash, comment: `${service}: image updates, from the images page` }), {
    refresh: [{ kind: "project", project }],
    paths: [serverTabHref(serverId, "images")],
  });
}
