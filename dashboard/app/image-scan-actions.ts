"use server";

import type { ConfigOutcome, Op } from "@/contract/types";
import { acceptanceProblems, acceptOps, imageScanOps, type Acceptance, type AcceptTarget } from "@/lib/image-scan-core";
import { imagePolicyOps, imageUpdatesOps } from "@/lib/image-updates-core";
import { serverTabHref } from "@/lib/nav-core";
import { runOp } from "@/lib/ops/action";
import { patchConfig } from "@/lib/ops/config";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { patchServerConfig } from "@/lib/ops/server-config";
import { projectDocument } from "@/lib/project-pipeline-data";
import { requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// The two switches edit the server's file on the `baseHash` the page was shown with (a file changed since is refused, not overwritten). Like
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
 * Accepts a vulnerability of the image a service runs: `run.vulnerabilities.ignore` of its project's file. The file is
 * read here and the edit refused if it changed since, so nothing of it is overwritten.
 */
export async function acceptVulnerabilityAction(serverId: string, target: AcceptTarget, acceptance: Acceptance): Promise<ActionOutcome<ConfigOutcome>> {
  await requireSession();
  const problem = Object.values(acceptanceProblems(acceptance, new Date().toISOString().slice(0, 10)))[0];
  if (problem) return refusal(problem, "invalid");
  const { project, service } = target;
  const file = await projectDocument(serverId, project);
  if (!file) return refusal(`The file of ${project} cannot be read.`, "invalid");
  const ops = acceptOps(file.doc, target, acceptance);
  if (!ops) return refusal(`The file of ${project} has no service named ${service}.`, "invalid");
  const locked = await stepUpError(stepUp.configEdit(ops), `accept ${acceptance.id} for ${service} of ${project}`);
  if (locked) return refusal(locked);
  return runOp(serverId, (ctx) => patchConfig(ctx, { project, ops, baseHash: file.hash, comment: `${service}: accept ${acceptance.id}, from the images page` }), {
    refresh: [{ kind: "project", project }],
    paths: [serverTabHref(serverId, "images")],
  });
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
