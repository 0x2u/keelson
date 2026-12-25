import "server-only";
import type { Deployment } from "@/contract/types";
import { AgentError } from "@/lib/agent-core";
import { projectVerdict } from "@/lib/api-token-projects";
import { findRoute, errorBody, SERVER_ROUTES, splitPath, statusOf, type Call, type Route } from "@/lib/api-v1-core";
import { FLEET_ROUTES } from "@/lib/api-v1-fleet";
import { STREAM_ROUTES } from "@/lib/api-v1-streams";
import { findApiToken, touchApiToken } from "@/lib/api-tokens";
import { parseBearer, tokenAllows, tokenStatus, type ApiScope, type ApiToken } from "@/lib/api-tokens-core";
import { audit, isLoginBlocked, loginBlockedForMs, recordLoginFailure } from "@/lib/auth/store";
import { requestIp } from "@/lib/client-ip";
import { refreshServer } from "@/lib/fleet-cache";
import { getHandoff } from "@/lib/handoff";
import { HANDOFF_ID } from "@/lib/handoff-core";
import { fromError, type OpResult } from "@/lib/ops/result";
import { actorOf, tokenContext, type RestContext } from "@/lib/ops/token-context";
import { getCredentials } from "@/lib/servers";

// The REST API under /api/v1: one route of Next (app/api/v1/[...path]) hands every request here. The proxy lets these paths
// through without a session, so this file is the one place that decides who may call (a bearer token, its scope, its servers,
// its projects),
// finds what is asked in the table of lib/api-v1-core.ts, and tells how it went.

const ROUTES: readonly Route[] = [...FLEET_ROUTES, ...SERVER_ROUTES, ...STREAM_ROUTES];

/** Every response is JSON and is never cached: it may be about a deployment that is running. */
export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export const failure = (status: number, error: string, headers?: Record<string, string>): Response => json(status, { error }, headers);

/**
 * Failures of one client address share the sign-in throttle's mechanism (and window and limit), under their own key:
 * a guessing script cannot lock the operator out of signing in, and an unauthorised call is never audited one by one,
 * so a flood cannot fill the log.
 */
const throttleKey = (ip: string): string => `api:${ip}`;

export interface Caller {
  token: ApiToken;
  ip: string;
}

export type Gate = { ok: true; caller: Caller } | { ok: false; response: Response };

function unauthorized(ip: string): Gate {
  recordLoginFailure(throttleKey(ip));
  return { ok: false, response: failure(401, "unauthorized", { "WWW-Authenticate": 'Bearer realm="keelson"' }) };
}

/**
 * Who is calling, and whether they may. 401 (one body for a missing, malformed, unknown, revoked or expired token),
 * 403 for a valid token that may not do this (audited), 429 for a client that failed too often.
 */
export function authenticate(request: Request, need: { scope: ApiScope; serverId?: string; unrestricted?: boolean }): Gate {
  const ip = requestIp(request);
  if (isLoginBlocked(throttleKey(ip))) {
    const seconds = Math.max(1, Math.ceil(loginBlockedForMs(throttleKey(ip)) / 1000));
    return { ok: false, response: failure(429, "too many failed attempts", { "Retry-After": String(seconds) }) };
  }
  const secret = parseBearer(request.headers.get("authorization"));
  if (secret === null) return unauthorized(ip);
  const token = findApiToken(secret);
  if (token === null || tokenStatus(token, Date.now()) !== "active") return unauthorized(ip);

  const verdict =
    need.unrestricted && (token.servers !== null || token.projects !== null)
      ? { ok: false as const, reason: "this needs a token that is not limited to some servers or projects" }
      : tokenAllows(token, need.scope, need.serverId);
  if (!verdict.ok) {
    audit("api_denied", `${request.method} ${new URL(request.url).pathname}: ${verdict.reason}`, ip, actorOf(token));
    return { ok: false, response: failure(403, `forbidden: ${verdict.reason}`) };
  }
  touchApiToken(token.id, ip);
  return { ok: true, caller: { token, ip } };
}

const BODY_MAX = 1024 * 1024;
/** What the agent accepts as the key of an idempotent write: printable, no spaces. */
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,128}$/;

/** The JSON body of a request, read up to a limit; undefined for none. A body that is too long or not JSON is answered at once. */
async function readBody(request: Request): Promise<{ body: unknown } | { response: Response }> {
  if (Number(request.headers.get("content-length") ?? 0) > BODY_MAX) return { response: failure(413, "the body is too long") };
  const reader = request.body?.getReader();
  if (!reader) return { body: undefined };
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > BODY_MAX) {
      await reader.cancel();
      return { response: failure(413, "the body is too long") };
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim() === "") return { body: undefined };
  try {
    return { body: JSON.parse(text) as unknown };
  } catch {
    return { response: json(400, { error: "the body is not JSON", code: "invalid" }) };
  }
}

/** An operation's answer as a response: nothing to say is 204, a failure keeps what the caller needs and nothing else. */
function answer(result: OpResult<unknown>, success = 200): Response {
  if (!result.ok) return json(statusOf(result.error), errorBody(result.error));
  return result.value === undefined || result.value === null ? new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } }) : json(success, result.value);
}

async function deploymentOrNone(ctx: RestContext, id: string): Promise<Deployment | undefined> {
  try {
    return await ctx.agent.get("GET /v2/deployments/{id}", { params: { id } });
  } catch (err) {
    if (err instanceof AgentError && err.status === 404) return undefined;
    throw err;
  }
}

/** Answers one request of the API. */
export async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const segments = splitPath(url.pathname);
  const found = segments === null ? ({ found: "none" } as const) : findRoute(ROUTES, request.method, segments);
  if (found.found === "none") return failure(404, "not found");
  if (found.found === "method") return failure(405, "method not allowed", { Allow: found.allow.join(", ") });

  const { route, params } = found;
  const gate = authenticate(request, { scope: route.scope, serverId: params.server, unrestricted: route.on === "fleet" && route.unrestricted });
  if (!gate.ok) return gate.response;
  const { token, ip } = gate.caller;

  const read = request.method === "GET";
  const sent = read ? { body: undefined } : await readBody(request);
  if ("response" in sent) return sent.response;
  const idempotencyKey = request.headers.get("idempotency-key") ?? undefined;
  if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) return json(400, { error: "the Idempotency-Key is 1 to 128 printable characters", code: "invalid" });
  let call: Call = { params, query: url.searchParams, body: sent.body, ...(idempotencyKey === undefined ? {} : { idempotencyKey }) };

  try {
    if (route.on === "fleet") return answer(await route.run(token, call));
    const server = getCredentials(params.server);
    if (!server) return failure(404, "server not found");
    const ctx = tokenContext(server, token, ip);
    if (token.projects !== null) {
      const verdict = await projectVerdict(token.projects, route, call, {
        deployment: async (id) => (await deploymentOrNone(ctx, id))?.project,
        handoff: (id) => (HANDOFF_ID.test(id) ? getHandoff(id)?.project : undefined),
      });
      if (!verdict.ok) {
        if (verdict.status === 404) return failure(404, verdict.reason);
        audit("api_denied", `${request.method} ${url.pathname}: ${verdict.reason}`, ip, actorOf(token));
        return failure(403, `forbidden: ${verdict.reason}`);
      }
      call = verdict.call;
    }
    const result = await route.run(ctx, call);
    // What a write changed is read again, so the dashboard's pages show it now and not at the next event.
    if (result.ok && !read) await refreshServer(server.id).catch((err) => console.error("api v1: refresh:", err));
    return answer(result, result.ok ? route.success?.(result.value) : undefined);
  } catch (err) {
    if (err instanceof AgentError) return answer(fromError(err));
    console.error("api v1:", err);
    return failure(500, "internal error");
  }
}
