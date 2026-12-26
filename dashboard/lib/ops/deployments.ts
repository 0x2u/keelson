import type { Deployment, Ref } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { audited } from "@/lib/ops/audit";
import { requireScope, type OpsContext } from "@/lib/ops/context";
import { isHandoff, type Handoff } from "@/lib/handoff-core";
import { wantsPeople } from "@/lib/approval-core";
import { failure, forbidden, fromError, invalid, ok, type OpResult } from "@/lib/ops/result";

// The operations on deployments, written once for the pages' actions, the operator API and the MCP. Each one checks the
// credential's scope, checks its input, asks the agent, and writes the audit line. The agent decides the rest (a gate, a
// busy service, nothing to roll back to) and its refusal comes back as the operation's own.

const subjectOf = (r: Ref): string => `${r.project}/${r.service}@${r.env}`;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const COMMIT = /^[0-9a-f]{7,64}$/;
const ENVIRONMENT = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface DeployInput {
  ref: Ref;
  /** At most one of these says what to deploy; none deploys what the project file names (the tag of its image, the head of its branch, its directory). */
  version?: string;
  tag?: string;
  digest?: string;
  /** A commit, to build. */
  sha?: string;
  branch?: string;
  /** Who asks, for a request that does not come from the API itself (a webhook says "push", "tag" or "workflow", as the agent names its triggers); "api" when absent. */
  trigger?: string;
  /** When the code was committed (RFC 3339): the agent measures the lead time of a change from it. */
  committedAt?: string;
  /** One per intended action: a repeat of the same call is answered with the first one's result. */
  idempotencyKey?: string;
}

/** Checks the input of a deploy: at most one thing to deploy, and a well-formed one. Returns what to send. */
function deployBody(input: DeployInput): OpResult<{ version?: string; tag?: string; digest?: string; sha?: string; branch?: string }> {
  const given = (["version", "tag", "digest", "sha"] as const).filter((k) => (input[k] ?? "").trim() !== "");
  if (given.length > 1) return invalid("version", "Say one thing to deploy: a version, a tag, a digest or a commit, not several.");
  const branch = input.branch?.trim();
  // Nothing named: the agent deploys what the project file names, and refuses what it cannot do so (a service built elsewhere).
  if (given.length === 0) return ok(branch ? { branch } : {});
  const key = given[0];
  const value = (input[key] as string).trim();
  if (key === "digest" && !DIGEST.test(value)) return invalid("digest", "A digest looks like sha256: followed by 64 hexadecimal characters.");
  if (key === "tag" && !TAG.test(value)) return invalid("tag", "A tag has letters, digits, dots, dashes and underscores, and no spaces.");
  if (key === "sha" && !COMMIT.test(value)) return invalid("sha", "A commit is 7 to 64 hexadecimal characters.");
  if (key === "version" && (value.length > 200 || /\s/.test(value))) return invalid("version", "A version has no spaces.");
  return ok({ [key]: value, ...(branch ? { branch } : {}) });
}

/**
 * Deploys a version, a tag, a digest or a commit. A commit of a service that builds on another server (`build.on`) is not sent
 * to the server that runs it: it is handed to the builder (lib/handoff.ts), which builds it while the service keeps serving, and
 * the answer is the handoff, not a deployment: no deployment of the serving server exists until the image has crossed.
 */
export async function deploy(ctx: OpsContext, input: DeployInput): Promise<OpResult<Deployment | Handoff>> {
  return audited<Deployment | Handoff>(
    ctx,
    "deployment_deploy",
    subjectOf(input.ref),
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      const body = deployBody(input);
      if (!body.ok) return body;
      try {
        const { sha, branch } = body.value;
        const trigger = input.trigger ?? "api";
        if (sha) {
          const builder = (await ctx.agent.get("GET /v2/services/{ref}", { params: { ref: refKey(input.ref) }, fresh: true })).build_on;
          if (builder) {
            if (!ctx.handoff) return failure("conflict", `This service is built on ${builder} (build.on) and this caller cannot hand a build to another server. ${ctx.server.name} is untouched.`, 409);
            return await ctx.handoff.start({ serving: ctx.server, builder, ref: input.ref, sha, ...(branch ? { branch } : {}), trigger, ...(input.committedAt ? { committedAt: input.committedAt } : {}), actor: ctx.actor, idempotencyKey: input.idempotencyKey });
          }
        }
        // A commit is built from an archive the agent downloads: it is told where, with a token that only lives for this build.
        const source = sha && ctx.sourceFor ? await ctx.sourceFor(input.ref, sha) : undefined;
        return ok(
          await ctx.agent.send("POST /v2/services/{ref}/deployments", {
            params: { ref: refKey(input.ref) },
            body: { ...body.value, ...(source ? { source } : {}), trigger, ...(input.committedAt ? { committed_at: input.committedAt } : {}) },
            idempotencyKey: input.idempotencyKey,
          }),
        );
      } catch (err) {
        return fromError(err);
      }
    },
    (d) => (isHandoff(d) ? `${d.status === "waiting" ? "next to build" : "building"} on ${d.builder.name} (${d.id})` : d.version),
    (d) => (isHandoff(d) ? "handoff_start" : undefined),
  );
}

export interface RollbackInput {
  ref: Ref;
  idempotencyKey?: string;
}

/** Puts the service back to the version it served before its last deployment. */
export async function rollback(ctx: OpsContext, input: RollbackInput): Promise<OpResult<Deployment>> {
  return audited(
    ctx,
    "deployment_rollback",
    subjectOf(input.ref),
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      try {
        return ok(await ctx.agent.send("POST /v2/services/{ref}/rollback", { params: { ref: refKey(input.ref) }, idempotencyKey: input.idempotencyKey }));
      } catch (err) {
        return fromError(err);
      }
    },
    (d) => `to ${d.version}`,
  );
}

export interface PromoteInput {
  /** The service whose version is promoted. */
  ref: Ref;
  /** The environment that receives it. */
  to: string;
  idempotencyKey?: string;
}

/** Deploys to another environment exactly what serves in this one, with no rebuild. */
export async function promote(ctx: OpsContext, input: PromoteInput): Promise<OpResult<Deployment>> {
  return audited(
    ctx,
    "deployment_promote",
    `${subjectOf(input.ref)} to ${input.to}`,
    async () => {
      const refused = requireScope(ctx, "deploy");
      if (refused) return refused;
      const to = input.to.trim();
      if (!ENVIRONMENT.test(to)) return invalid("to", "Name the environment to promote to.");
      if (to === input.ref.env) return invalid("to", "An environment cannot be promoted to itself.");
      try {
        return ok(await ctx.agent.send("POST /v2/services/{ref}/promote", { params: { ref: refKey(input.ref) }, body: { to }, idempotencyKey: input.idempotencyKey }));
      } catch (err) {
        return fromError(err);
      }
    },
    (d) => d.version,
  );
}

export interface DeploymentInput {
  id: string;
  idempotencyKey?: string;
}

/** An id is what the agent wrote: a short run of characters that cannot climb a path. */
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

async function onDeployment(ctx: OpsContext, event: string, input: DeploymentInput, call: () => Promise<Deployment>): Promise<OpResult<Deployment>> {
  return audited(ctx, event, `deployment ${input.id}`, async () => {
    const refused = requireScope(ctx, "deploy");
    if (refused) return refused;
    if (!ID.test(input.id)) return invalid("id", "That is not a deployment id.");
    try {
      return ok(await call());
    } catch (err) {
      return fromError(err);
    }
  });
}

/** Stops a deployment that is pending or running. */
export const cancel = (ctx: OpsContext, input: DeploymentInput): Promise<OpResult<Deployment>> =>
  onDeployment(ctx, "deployment_cancel", input, () => ctx.agent.send("POST /v2/deployments/{id}/cancel", { params: { id: input.id }, idempotencyKey: input.idempotencyKey }));

/** Deploys the same version again as a new deployment. */
export const retry = (ctx: OpsContext, input: DeploymentInput): Promise<OpResult<Deployment>> =>
  onDeployment(ctx, "deployment_retry", input, () => ctx.agent.send("POST /v2/deployments/{id}/retry", { params: { id: input.id }, idempotencyKey: input.idempotencyKey }));

export interface DecisionInput extends DeploymentInput {
  comment?: string;
}

const COMMENT_MAX = 500;

function decision(event: string, path: "POST /v2/deployments/{id}/approve" | "POST /v2/deployments/{id}/reject") {
  return async (ctx: OpsContext, input: DecisionInput): Promise<OpResult<Deployment>> => {
    const comment = input.comment?.trim();
    if (comment && comment.length > COMMENT_MAX) {
      return audited(ctx, event, `deployment ${input.id}`, async () => invalid("comment", `A comment is at most ${COMMENT_MAX} characters.`));
    }
    return onDeployment(ctx, event, input, () => ctx.agent.send(path, { params: { id: input.id }, body: comment ? { comment } : {}, idempotencyKey: input.idempotencyKey }));
  };
}

const decideYes = decision("deployment_approve", "POST /v2/deployments/{id}/approve");

/**
 * Approves a deployment that waits behind a manual gate: it goes on with the last approval the gate needs. Where the gate
 * counts people, an API token's is refused: whoever holds one would count twice, or approve what they asked for.
 */
export async function approve(ctx: OpsContext, input: DecisionInput): Promise<OpResult<Deployment>> {
  if (ctx.token && ID.test(input.id)) {
    try {
      const { approval } = await ctx.agent.get("GET /v2/deployments/{id}", { params: { id: input.id }, fresh: true });
      if (approval && wantsPeople(approval)) return audited(ctx, "deployment_approve", `deployment ${input.id}`, async () => forbidden("this gate counts people: approve it in the dashboard, signed in"));
    } catch (err) {
      return fromError(err);
    }
  }
  return decideYes(ctx, input);
}

/** Refuses a deployment that waits behind a manual gate: it is cancelled. */
export const reject = decision("deployment_reject", "POST /v2/deployments/{id}/reject");
