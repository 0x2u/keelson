import type { AdoptResult, Ref } from "@/contract/types";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { fromError, invalid, ok, type OpResult } from "@/lib/ops/result";

// Adopting a container that runs on the server and that Keelson only observes: the agent writes a service from the container's
// real state into a project's file. It writes a file that decides what runs, so it needs the `config` scope.

const CONTAINER = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export interface AdoptInput {
  /** The observed container's name. */
  container: string;
  /** The service to create: its project is created when it does not exist, its environment is production when absent. */
  ref: Pick<Ref, "project" | "service"> & { env?: string };
  /** The hash of the project's file the service is added to; absent when the project is new. */
  baseHash?: string;
  comment?: string;
  idempotencyKey?: string;
}

/** Writes the service of an observed container into the project's file and returns the file after it, with what the agent suggests to check. */
export async function adoptObserved(ctx: OpsContext, input: AdoptInput): Promise<OpResult<AdoptResult>> {
  return audited(
    ctx,
    "observed_adopt",
    `${input.container} as ${input.ref.project}/${input.ref.service}`,
    async () => {
      const refused = requireScope(ctx, "config");
      if (refused) return refused;
      if (!CONTAINER.test(input.container)) return invalid("container", "That is not a container's name.");
      if (!NAME.test(input.ref.project)) return invalid("ref.project", "That is not a project's name.");
      if (!NAME.test(input.ref.service)) return invalid("ref.service", "That is not a service's name.");
      if (input.ref.env !== undefined && !NAME.test(input.ref.env)) return invalid("ref.env", "That is not an environment's name.");
      try {
        return ok(
          await ctx.agent.send("POST /v2/server/observed/{container}/adopt", {
            params: { container: input.container },
            // The agent reads an empty environment as production.
            body: { ref: { project: input.ref.project, service: input.ref.service, env: input.ref.env ?? "production" }, ...(input.baseHash ? { base_hash: input.baseHash } : {}), ...(input.comment ? { comment: input.comment } : {}) },
            idempotencyKey: input.idempotencyKey,
          }),
        );
      } catch (err) {
        return fromError(err);
      }
    },
    (r) => `(${r.project}/${r.service}@${r.env})`,
  );
}
