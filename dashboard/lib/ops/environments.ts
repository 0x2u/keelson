import type { DeployRequest, EnvironmentResult } from "@/contract/types";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { fromError, invalid, ok, type OpResult } from "@/lib/ops/result";

// Previews: the environments a template (`per: pull_request`) generates. Creating one deploys into it; deleting one takes it
// down. Both are deployments' work (scope `deploy`): what runs in a preview is what the template's file says.

/**
 * The number in a preview's name: the agent names the environment of pull request 42 "pr-42", and takes the number alone in
 * its paths.
 */
const pullRequestOf = (name: string): string | null => /^(?:pr-)?([1-9]\d{0,5})$/.exec(name)?.[1] ?? null;
const ONE_OF = ["version", "tag", "digest", "sha"] as const;

export interface PutPreviewInput {
  project: string;
  /** The preview's name: "pr-42". */
  name: string;
  /** The declared environment to generate from; absent when the project has just one. */
  template?: string;
  /** Which version of each service to deploy; a service left out is not deployed. Each names exactly one of version, tag, digest, sha. */
  services: Record<string, DeployRequest>;
  idempotencyKey?: string;
}

/** Creates the preview, or deploys a new version into it (which also renews its lifetime). */
export async function putPreview(ctx: OpsContext, input: PutPreviewInput): Promise<OpResult<EnvironmentResult>> {
  return audited(
    ctx,
    "preview_put",
    `${input.project}@${input.name}`,
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      const pr = pullRequestOf(input.name);
      if (pr === null) return invalid("name", "A preview is named after its pull request (pr-42).");
      const names = Object.keys(input.services);
      if (names.length === 0) return invalid("services", "Say which service to deploy into the preview, and which version.");
      for (const service of names) {
        const given = ONE_OF.filter((k) => (input.services[service][k] ?? "").trim() !== "");
        if (given.length !== 1) return invalid(`services.${service}`, "Say one thing to deploy: a version, a tag, a digest or a commit.");
      }
      try {
        // A service that names a commit is built from an archive the agent downloads: tell it where (see deploy).
        const services: PutPreviewInput["services"] = {};
        for (const [service, request] of Object.entries(input.services)) {
          const sha = request.sha?.trim();
          const source = sha && ctx.sourceFor ? await ctx.sourceFor({ project: input.project, service, env: `pr-${pr}` }, sha) : undefined;
          services[service] = source ? { ...request, source } : request;
        }
        return ok(await ctx.agent.send("PUT /v2/projects/{project}/environments/{pr}", { params: { project: input.project, pr }, body: { ...(input.template ? { template: input.template } : {}), services }, idempotencyKey: input.idempotencyKey }));
      } catch (err) {
        return fromError(err);
      }
    },
    (e) => `(${e.created ? "created" : "updated"}, ${e.deployments.length} deployment${e.deployments.length === 1 ? "" : "s"})`,
  );
}

export interface DeletePreviewInput {
  project: string;
  name: string;
  idempotencyKey?: string;
}

/** Takes a preview down. */
export async function deletePreview(ctx: OpsContext, input: DeletePreviewInput): Promise<OpResult<null>> {
  return audited(ctx, "preview_delete", `${input.project}@${input.name}`, async () => {
    const refused = requireScope(ctx, "deploy");
    if (refused) return refused;
    const pr = pullRequestOf(input.name);
    if (pr === null) return invalid("name", "That is not a preview's name (pr-42).");
    try {
      await ctx.agent.send("DELETE /v2/projects/{project}/environments/{pr}", { params: { project: input.project, pr }, idempotencyKey: input.idempotencyKey });
      return ok(null);
    } catch (err) {
      return fromError(err);
    }
  });
}
