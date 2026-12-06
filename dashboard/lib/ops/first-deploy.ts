import "server-only";
import { deploy } from "@/lib/ops/deployments";
import type { OpsContext } from "@/lib/ops/context";

/**
 * Starts the first deployment of what a new project runs from an image: its production services of kind container whose image
 * comes from a registry (a build needs a commit, which someone chooses), that nothing has deployed yet. Each one deploys what its
 * file names, the tag of its image, exactly as the Deploy button does with the field left empty, and is audited as a deployment.
 *
 * It never fails the creation: the project exists once its file is written, and a deployment that does not start (a missing
 * secret, an image that is not there) is told by the project page, which is where the person goes next. Returns how many started.
 */
export async function deployNewImages(ctx: OpsContext, project: string): Promise<number> {
  let services;
  try {
    services = (await ctx.agent.get("GET /v2/projects/{project}/services", { params: { project }, query: { env: "production", kind: "container", limit: 100 }, fresh: true })).items;
  } catch {
    return 0;
  }
  let started = 0;
  for (const s of services) {
    if (!s.enabled || s.version !== undefined || s.plan?.image === undefined || s.plan.build !== undefined) continue;
    const result = await deploy(ctx, { ref: { project: s.project, service: s.service, env: s.env }, trigger: "manual" });
    if (result.ok) started++;
  }
  return started;
}
