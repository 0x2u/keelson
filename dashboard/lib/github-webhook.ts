import "server-only";
import { createHash } from "node:crypto";
import type { DeployRequest, Ref } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { audit } from "@/lib/auth/store";
import { fleetSnapshots } from "@/lib/fleet-cache";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { rememberCommits } from "@/lib/commit-info";
import {
  MAX_BODY_BYTES,
  PullRequestPayload,
  PushPayload,
  WorkflowRunPayload,
  acceptPull,
  acceptPush,
  acceptRun,
  commitTold,
  planPull,
  planPush,
  planRun,
  targetsFor,
  verifyAnySignature,
  type Action,
  type DeliveryOutcome,
  type Plan,
} from "@/lib/github-webhook-core";
import { handoffHost } from "@/lib/handoff";
import { isHandoff, startedText, type Handoff } from "@/lib/handoff-core";
import { webhookSecrets } from "@/lib/integrations";
import type { OpsContext } from "@/lib/ops/context";
import { deploy } from "@/lib/ops/deployments";
import { sourceFor } from "@/lib/ops/source-for";
import { deletePreview, putPreview } from "@/lib/ops/environments";
import type { OpResult } from "@/lib/ops/result";
import { followPreview, type FollowedPreview } from "@/lib/preview-status";
import { getCredentials } from "@/lib/servers";
import { claimDelivery, recordDelivery } from "@/lib/webhook-deliveries";

// POST /api/webhooks/github: what GitHub tells the dashboard (a push, a finished CI run, a pull request) becomes deployments
// and previews. Nothing is configured here: the project file says which repository is its source and which triggers deploy
// which service, the agent publishes that, and the fleet cache holds it, so the delivery is matched to what the servers
// declare, and the deployments go through the same operations as the buttons. A signature that matches none of the webhook
// secrets of the GitHub connections is refused before anything else is read.

/** What the handler needs from outside; replaced in tests. */
export interface WebhookDeps {
  secrets(): string[];
  snapshots(): Promise<ServerSnapshot[]>;
  /** The operations context for a server, acting as the webhook with the `deploy` scope; undefined for a server that is not registered. */
  context(serverId: string): OpsContext | undefined;
  /** Has the pull request show how its preview goes. */
  follow(preview: FollowedPreview): void;
  now(): number;
}

export const defaultDeps: WebhookDeps = {
  secrets: () => webhookSecrets(),
  snapshots: fleetSnapshots,
  context(serverId) {
    const server = getCredentials(serverId);
    if (!server || server.unreadable) return undefined;
    return {
      agent: agentFor(server, "dashboard"),
      server: { id: server.id, name: server.name },
      actor: "github-webhook",
      scope: "deploy",
      audit: (e) => audit(e.event, e.detail, undefined, e.actor),
      sourceFor: sourceFor(serverId),
      handoff: handoffHost(),
    };
  },
  follow: (preview) => followPreview(preview),
  now: Date.now,
};

/** What a delivery did to one service or preview. */
export interface DeliveryResult {
  server: string;
  project: string;
  /** `service@env` for a deployment, the preview's name for a preview. */
  target: string;
  outcome: DeliveryOutcome;
  detail: string;
  deployment_id?: string;
  /** A commit of a service that builds on another server is not deployed yet: it is being built, and this says where. */
  handoff?: { id: string; builder: string; builder_deployment_id?: string };
}

const json = (status: number, body: Record<string, unknown>): Response => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const DELIVERY_ID = /^[A-Za-z0-9-]{8,64}$/;
/** An error's text as a short line for the delivery's detail. */
const terse = (text: string): string => text.replace(/\s+/g, " ").slice(0, 300);

/** The key that makes a retry of the same action the same request: a GitHub redelivery must not deploy twice even when the first answer was lost. */
const keyOf = (deliveryId: string, action: Action, target: string): string => createHash("sha256").update(`${deliveryId}\0${action.serverId}\0${action.project}\0${target}`).digest("hex");

const describe = (result: OpResult<unknown>): string => (result.ok ? "" : terse(result.error.message));

/** What the table of deliveries records about an action: the commit and branch it concerns (a removal has none), and the event's key (a removal has none). */
function recordOf(action: Action): { branch: string; sha: string; runKey: string | null } {
  if (action.kind === "deploy") return { branch: action.branch ?? "", sha: action.sha, runKey: action.runKey };
  if (action.kind === "preview") return { branch: action.headBranch ?? "", sha: action.sha, runKey: action.runKey };
  return { branch: "", sha: "", runKey: null };
}

/** Runs one action: claims it for this delivery, asks the agent through the operation, and records how it ended. */
async function perform(deps: WebhookDeps, deliveryId: string, repo: string, action: Action): Promise<DeliveryResult> {
  const where = { server: action.serverName, project: action.project };
  const ctx = deps.context(action.serverId);
  const [service, env, target] = action.kind === "deploy" ? [action.service, action.env, `${action.service}@${action.env}`] : ["*", action.name, action.name];
  const ref: Ref = { project: action.project, service, env };
  const base = { deliveryId, repo, serverId: action.serverId, ...ref, ...recordOf(action) };

  const claim = claimDelivery(base, deps.now());
  if (!claim.claimed) return { ...where, target, outcome: "skipped", detail: `already handled (${claim.existing.outcome}: ${claim.existing.detail})` };
  const finish = (outcome: DeliveryOutcome, detail: string, deploymentId?: string, handoff?: Handoff): DeliveryResult => {
    recordDelivery({ ...base, outcome, detail, deploymentId: deploymentId ?? null }, deps.now());
    return {
      ...where,
      target,
      outcome,
      detail,
      ...(deploymentId ? { deployment_id: deploymentId } : {}),
      ...(handoff ? { handoff: { id: handoff.id, builder: handoff.builder.name, ...(handoff.builder.deployment_id ? { builder_deployment_id: handoff.builder.deployment_id } : {}) } } : {}),
    };
  };
  if (!ctx) return finish("failed", "the server is not registered any more");

  const idempotencyKey = keyOf(deliveryId, action, target);
  if (action.kind === "deploy") {
    const result = await deploy(ctx, {
      ref,
      sha: action.sha,
      ...(action.branch ? { branch: action.branch } : {}),
      trigger: action.trigger,
      ...(action.committedAt ? { committedAt: action.committedAt } : {}),
      idempotencyKey,
    });
    if (!result.ok) return finish("failed", describe(result));
    // The delivery is handled (a redelivery must not build it twice) and says what is true: it is being built, not deployed yet.
    if (isHandoff(result.value)) return finish("deployed", `${action.trigger} of ${action.sha.slice(0, 7)}: ${startedText(result.value)} (${result.value.id})`, undefined, result.value);
    return finish("deployed", `${action.trigger} of ${action.sha.slice(0, 7)}`, result.value.id);
  }
  if (action.kind === "preview") {
    const request: DeployRequest = { sha: action.sha, ...(action.headBranch ? { branch: action.headBranch } : {}) };
    const result = await putPreview(ctx, {
      project: action.project,
      name: action.name,
      template: action.template,
      services: Object.fromEntries(action.services.map((s) => [s, request])),
      idempotencyKey,
    });
    deps.follow({
      serverId: action.serverId,
      project: action.project,
      name: action.name,
      repo,
      sha: action.sha,
      domain: (result.ok && result.value.domain) || null,
      deploymentIds: result.ok ? result.value.deployments.map((d) => d.id) : null,
    });
    return result.ok ? finish("deployed", `${result.value.created ? "created" : "updated"} at ${action.sha.slice(0, 7)}`, result.value.deployments[0]?.id) : finish("failed", describe(result));
  }
  const result = await deletePreview(ctx, { project: action.project, name: action.name, idempotencyKey });
  return result.ok ? finish("deployed", "removed") : finish("failed", describe(result));
}

async function run(deps: WebhookDeps, deliveryId: string, event: string, repo: string, plan: Plan): Promise<Response> {
  const results: DeliveryResult[] = [];
  for (const action of plan.actions) results.push(await perform(deps, deliveryId, repo, action));
  const failed = results.some((r) => r.outcome === "failed");
  // A non-2xx answer makes GitHub flag the delivery and offer a redelivery: that retries what failed and leaves what deployed.
  return json(failed ? 502 : 200, { event, repo, results, skipped: plan.skipped });
}

/** Reads the raw body, refusing one larger than the limit (declared or not). */
async function readBody(request: Request): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.length > MAX_BODY_BYTES ? null : bytes;
}

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, body: Uint8Array): T | null {
  try {
    const result = schema.safeParse(JSON.parse(new TextDecoder().decode(body)));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

type Planned = { repo: string; plan: Plan } | { answer: Response };

const ignored = (reason: string): Planned => ({ answer: json(202, { ignored: reason }) });
const malformed = (event: string): Planned => ({ answer: json(400, { error: `the ${event} payload is not what was expected` }) });
const NO_PROJECT = "no project declares this repository as its source";

/** Keeps what the commit of a delivery is called: the pages name what they deploy by it. */
function remember(repo: string, sha: string, head: Parameters<typeof commitTold>[0]): void {
  const info = commitTold(head);
  if (info) rememberCommits(repo, [{ sha, info }]);
}

/** Reads the delivery and decides, from what the servers declare, what it does. Nothing is changed on a server here. */
async function planOf(deps: WebhookDeps, event: string, body: Uint8Array): Promise<Planned> {
  if (event === "push") {
    const payload = parse(PushPayload, body);
    if (!payload) return malformed(event);
    const decision = acceptPush(payload);
    if (!decision.accepted) return ignored(decision.reason);
    const targets = targetsFor(await deps.snapshots(), decision.push.repo);
    if (targets.length > 0) remember(decision.push.repo, decision.push.sha, payload.head_commit);
    return targets.length === 0 ? ignored(NO_PROJECT) : { repo: decision.push.repo, plan: planPush(targets, decision.push) };
  }
  if (event === "workflow_run") {
    const payload = parse(WorkflowRunPayload, body);
    if (!payload) return malformed(event);
    const decision = acceptRun(payload);
    if (!decision.accepted) return ignored(decision.reason);
    const targets = targetsFor(await deps.snapshots(), decision.run.repo);
    if (targets.length > 0) remember(decision.run.repo, decision.run.sha, payload.workflow_run.head_commit);
    return targets.length === 0 ? ignored(NO_PROJECT) : { repo: decision.run.repo, plan: planRun(targets, decision.run) };
  }
  if (event === "pull_request") {
    const payload = parse(PullRequestPayload, body);
    if (!payload) return malformed(event);
    const decision = acceptPull(payload);
    if (!decision.accepted) return ignored(decision.reason);
    const targets = targetsFor(await deps.snapshots(), decision.pull.repo);
    return targets.length === 0 ? ignored(NO_PROJECT) : { repo: decision.pull.repo, plan: planPull(targets, decision.pull) };
  }
  return ignored(`${event} deliveries are not used`);
}

/** The handler of POST /api/webhooks/github. */
export async function handleGithubWebhook(request: Request, deps: WebhookDeps = defaultDeps): Promise<Response> {
  const secrets = deps.secrets();
  if (secrets.length === 0) return json(503, { error: "no webhook secret is configured: add a GitHub connection with one" });
  const body = await readBody(request);
  if (body === null) return json(413, { error: "the delivery is too large" });
  if (!verifyAnySignature(secrets, body, request.headers.get("x-hub-signature-256"))) return json(401, { error: "the signature does not match" });

  const event = request.headers.get("x-github-event") ?? "";
  const deliveryId = request.headers.get("x-github-delivery") ?? "";
  if (event === "ping") return json(200, { pong: true });
  if (!DELIVERY_ID.test(deliveryId)) return json(400, { error: "the delivery has no valid id" });

  const planned = await planOf(deps, event, body);
  if ("answer" in planned) return planned.answer;
  return run(deps, deliveryId, event, planned.repo, planned.plan);
}
