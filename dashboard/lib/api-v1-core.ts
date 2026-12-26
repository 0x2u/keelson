import { endpoints, type EndpointKey } from "@/contract/endpoints";
import type { Action, DeployRequest, DeploymentSummary, Op, Ref, VolumePolicy } from "@/contract/types";
import type { GetKey } from "@/lib/agent";
import type { ApiScope, ApiToken } from "@/lib/api-tokens-core";
import * as config from "@/lib/ops/config";
import * as databases from "@/lib/ops/databases";
import * as deployments from "@/lib/ops/deployments";
import * as environments from "@/lib/ops/environments";
import * as handoffs from "@/lib/ops/handoffs";
import { isHandoff } from "@/lib/handoff-core";
import * as jobs from "@/lib/ops/jobs";
import * as notifications from "@/lib/ops/notifications";
import * as observed from "@/lib/ops/observed";
import { fromError, invalid, ok, type OpError, type OpResult } from "@/lib/ops/result";
import * as secrets from "@/lib/ops/secrets";
import * as serverConfig from "@/lib/ops/server-config";
import * as services from "@/lib/ops/services";
import type { RestContext } from "@/lib/ops/token-context";

// The operator API, as a table. /api/v1 reflects the agent's endpoints (contract/endpoints.ts): `/api/v1/servers/{server}/...`
// is a server's own path without `/v2`, and the dashboard adds `/servers`, `/projects`, `/deployments` and `/audit`, which say
// something about every server. A read is the agent's read, passed through; a write goes through the operation the pages'
// actions call (lib/ops), which checks the scope, checks the input, asks the agent and writes the audit line. This file is the
// whole list of what the API does and what each call needs; lib/api-v1.ts only authenticates, finds the route and answers.

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** What a route is called with: the path's parameters, the query, the JSON body, and the key that makes a repeated write one. */
export interface Call {
  params: Readonly<Record<string, string>>;
  query: URLSearchParams;
  body: unknown;
  idempotencyKey?: string;
}

export interface RouteBase {
  method: Method;
  /** The path after `/api/v1`, with `{name}` for a parameter: `servers/{server}/services/{ref}`. */
  pattern: string;
  /** What a token needs. A route refuses by this before it runs, and the operation behind a write checks the same scope again. */
  scope: ApiScope;
}

/** A route about one server, answered by its agent: `{server}` is in the path. */
export interface ServerRoute extends RouteBase {
  on: "server";
  run: (ctx: RestContext, call: Call) => Promise<OpResult<unknown>>;
  /** The HTTP status of an answer that worked, when it is not 200: a request that was accepted and is carried on is 202. */
  success?: (value: unknown) => number;
}

// --- Paths ---------------------------------------------------------------------------------------------------------------------

export const API_PREFIX = "/api/v1";

/**
 * The segments of a request path after `/api/v1`, each one decoded (an `{ref}` is one segment with its `/` escaped). Null for a
 * path that is not under the API or that could climb out of it: an empty or dot segment, a backslash, a control character.
 */
export function splitPath(pathname: string): string[] | null {
  if (pathname !== API_PREFIX && !pathname.startsWith(`${API_PREFIX}/`)) return null;
  const raw = pathname.slice(API_PREFIX.length).split("/").slice(1);
  if (raw.at(-1) === "") raw.pop();
  const segments: string[] = [];
  for (const part of raw) {
    let segment: string;
    try {
      segment = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (segment === "" || segment === "." || segment === ".." || /[\\\u0000-\u001f\u007f]/.test(segment)) return null;
    segments.push(segment);
  }
  return segments;
}

const partsOf = (pattern: string): string[] => pattern.split("/");
const isParam = (part: string): boolean => part.startsWith("{") && part.endsWith("}");

/** The parameters a pattern takes from the segments, or undefined when the path is not that pattern's. */
export function matchPattern(pattern: string, segments: readonly string[]): Record<string, string> | undefined {
  const parts = partsOf(pattern);
  if (parts.length !== segments.length) return undefined;
  const params: Record<string, string> = {};
  for (const [i, part] of parts.entries()) {
    if (isParam(part)) params[part.slice(1, -1)] = segments[i];
    else if (part !== segments[i]) return undefined;
  }
  return params;
}

export type Matched<R extends RouteBase> = { found: "route"; route: R; params: Record<string, string> } | { found: "method"; allow: Method[] } | { found: "none" };

/** The route of a method and a path; when only another method answers the path, the methods that do. */
export function findRoute<R extends RouteBase>(routes: readonly R[], method: string, segments: readonly string[]): Matched<R> {
  const allow = new Set<Method>();
  for (const route of routes) {
    const params = matchPattern(route.pattern, segments);
    if (params === undefined) continue;
    if (route.method === method) return { found: "route", route, params };
    allow.add(route.method);
  }
  return allow.size > 0 ? { found: "method", allow: [...allow] } : { found: "none" };
}

// --- Answers -------------------------------------------------------------------------------------------------------------------

/** The statuses an operation's failure keeps when it is told to a caller of the API. */
const KEPT = new Set([400, 403, 404, 409, 503]);

/**
 * The HTTP status of a failure. What the caller did wrong (400, 403, 404, 409) and an agent that says it is not available (503)
 * keep their meaning; anything else is the dashboard's trouble with its agent and says 502 — a 401 above all, which is the
 * agent refusing the dashboard's credentials and must not read as a refusal of the caller's own token.
 */
export function statusOf(error: Pick<OpError, "status">): number {
  return KEPT.has(error.status) ? error.status : 502;
}

/** The body of a failure: a short reason, the agent's code, where a document is wrong, and the hash a changed file now has. Never a stack or a credential. */
export function errorBody(error: OpError): { error: string; code: string; issues?: OpError["issues"]; hash?: string } {
  return { error: error.status === 401 ? "the agent refused the dashboard's credentials" : error.message, code: error.code, ...(error.issues.length > 0 ? { issues: error.issues } : {}), ...(error.hash === undefined ? {} : { hash: error.hash }) };
}

/** What a read of the agent makes of whatever it threw. */
export async function attempt<T>(run: () => Promise<T>): Promise<OpResult<T>> {
  try {
    return ok(await run());
  } catch (err) {
    return fromError(err);
  }
}

// --- Bodies --------------------------------------------------------------------------------------------------------------------

/**
 * The fields of a JSON body, read one at a time with their type checked; what the body has that nobody read is a mistake the
 * caller is told about (a typo must not make a deploy go out without its tag). `error()` says the first problem, if any.
 */
export class Reader {
  private readonly seen = new Set<string>();
  private problem: OpResult<never> | undefined;
  private readonly fields: Record<string, unknown>;

  constructor(body: unknown) {
    if (body === undefined || body === null) this.fields = {};
    else if (typeof body === "object" && !Array.isArray(body)) this.fields = body as Record<string, unknown>;
    else {
      this.fields = {};
      this.problem = invalid("body", "The body is a JSON object.");
    }
  }

  private take(key: string, accepts: (v: unknown) => boolean, what: string): unknown {
    this.seen.add(key);
    const value = this.fields[key];
    if (value === undefined) return undefined;
    if (!accepts(value)) {
      this.problem ??= invalid(key, `${key} is ${what}.`);
      return undefined;
    }
    return value;
  }

  str(key: string): string | undefined {
    return this.take(key, (v) => typeof v === "string", "a string") as string | undefined;
  }

  bool(key: string): boolean | undefined {
    return this.take(key, (v) => typeof v === "boolean", "true or false") as boolean | undefined;
  }

  int(key: string): number | undefined {
    return this.take(key, (v) => Number.isInteger(v), "a whole number") as number | undefined;
  }

  strings(key: string): string[] | undefined {
    return this.take(key, (v) => Array.isArray(v) && v.every((x) => typeof x === "string"), "a list of strings") as string[] | undefined;
  }

  /** An object whose values are all strings: secrets to set. */
  stringMap(key: string): Record<string, string> | undefined {
    return this.take(key, (v) => typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string"), "an object of strings") as Record<string, string> | undefined;
  }

  /** An object, whose own fields the agent checks. */
  object<T extends object>(key: string): T | undefined {
    return this.take(key, (v) => typeof v === "object" && v !== null && !Array.isArray(v), "an object") as T | undefined;
  }

  /** A list whose items the agent checks. */
  list<T>(key: string): T[] | undefined {
    return this.take(key, Array.isArray, "a list") as T[] | undefined;
  }

  /** The first problem of the body: a wrong type, or a field nobody asked for. */
  error(): OpResult<never> | undefined {
    if (this.problem) return this.problem;
    const extra = Object.keys(this.fields).find((k) => !this.seen.has(k));
    return extra === undefined ? undefined : invalid(extra, `${extra} is not a field of this request.`);
  }
}

/** The parts of a service's reference, `project/service@env`, as the path carries it. */
export function parseRef(ref: string): Ref | undefined {
  const m = /^([^/@]+)\/([^/@]+)@([^/@]+)$/.exec(ref);
  return m ? { project: m[1], service: m[2], env: m[3] } : undefined;
}

const badRef = (ref: string): OpResult<never> => invalid("ref", `A service is written project/service@environment, not "${ref}".`);

/** An operation on the service the path names, with the body read by `read`; a body or a reference that is wrong is refused before the agent is asked. */
export function onService<R, I>(
  read: (r: Reader, ref: Ref, call: Call) => I,
  op: (ctx: RestContext, input: I) => Promise<OpResult<R>>,
): (ctx: RestContext, call: Call) => Promise<OpResult<R>> {
  return async (ctx, call) => {
    const ref = parseRef(call.params.ref);
    if (!ref) return badRef(call.params.ref);
    const reader = new Reader(call.body);
    const input = read(reader, ref, call);
    return reader.error() ?? op(ctx, input);
  };
}

/** An operation whose input is the body and the path's parameters: `read` gives the input, the body checked after. */
export function onBody<R, I>(
  read: (r: Reader, call: Call) => I,
  op: (ctx: RestContext, input: I) => Promise<OpResult<R>>,
): (ctx: RestContext, call: Call) => Promise<OpResult<R>> {
  return async (ctx, call) => {
    const reader = new Reader(call.body);
    const input = read(reader, call);
    return reader.error() ?? op(ctx, input);
  };
}

/** A query parameter that is a whole number, for a path that takes it from the query. */
export function intParam(value: string | null, fallback: number, min: number, max: number): number | null {
  if (value === null || value === "") return fallback;
  if (!/^\d{1,9}$/.test(value)) return null;
  const n = Number(value);
  return n >= min && n <= max ? n : null;
}

// --- The table -----------------------------------------------------------------------------------------------------------------

/** The agent's own parameters of a route: everything in the path but the server. */
const agentParams = (params: Call["params"]): Record<string, string> => {
  const { server, ...rest } = params;
  void server;
  return rest;
};

/** The query of a call as the agent takes it: a name given twice is a list. */
export function queryOf(query: URLSearchParams): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const name of new Set(query.keys())) {
    const values = query.getAll(name);
    out[name] = values.length === 1 ? values[0] : values;
  }
  return out;
}

/**
 * The reads: every GET of the agent that answers JSON, under its own path. The streams that never end (the server's events, the
 * live statistics) are the browser's and are not here; a service's log and a deployment's events are, collected for a moment
 * (lib/api-v1-streams.ts). The Prometheus text is the agent's own address to scrape, not an API of the dashboard.
 */
function reads(): ServerRoute[] {
  const out: ServerRoute[] = [];
  for (const [key, spec] of Object.entries(endpoints)) {
    if (spec.method !== "GET" || spec.auth !== "read" || spec.stream || "rawResponse" in spec) continue;
    out.push({
      on: "server",
      method: "GET",
      pattern: `servers/{server}${spec.path.slice("/v2".length)}`,
      scope: "read",
      run: (ctx, call) => attempt(() => ctx.agent.get(key as GetKey, { params: agentParams(call.params), query: queryOf(call.query) } as never)),
    });
  }
  return out;
}

const write = (method: Exclude<Method, "GET">, key: EndpointKey, scope: Exclude<ApiScope, "read">, run: ServerRoute["run"], success?: ServerRoute["success"]): ServerRoute => ({
  on: "server",
  method,
  pattern: `servers/{server}${endpoints[key].path.slice("/v2".length)}`,
  scope,
  run,
  ...(success ? { success } : {}),
});

const onDeployment = (op: (ctx: RestContext, input: deployments.DeploymentInput) => Promise<OpResult<unknown>>) =>
  onBody((_r, call) => ({ id: call.params.id, idempotencyKey: call.idempotencyKey }), op);

const decide = (op: (ctx: RestContext, input: deployments.DecisionInput) => Promise<OpResult<unknown>>) =>
  onBody((r, call) => ({ id: call.params.id, comment: r.str("comment"), idempotencyKey: call.idempotencyKey }), op);

/** The ops of a document: what the agent applies, checked by the agent. */
const opsOf = (r: Reader): Op[] | undefined => r.list<Op>("ops");

/** Every write: the scope it needs is the one its operation checks. */
function writes(): ServerRoute[] {
  return [
    // Services.
    write("POST", "POST /v2/services/{ref}/actions", "deploy", onService((r, ref, call) => ({ ref, action: (r.str("action") ?? "") as Action, idempotencyKey: call.idempotencyKey }), services.act)),

    // Deployments.
    write("POST", "POST /v2/services/{ref}/deployments", "deploy", onService((r, ref, call) => ({
      ref,
      version: r.str("version"),
      tag: r.str("tag"),
      digest: r.str("digest"),
      sha: r.str("sha"),
      branch: r.str("branch"),
      trigger: r.str("trigger"),
      committedAt: r.str("committed_at"),
      idempotencyKey: call.idempotencyKey,
    }), deployments.deploy), (v) => (isHandoff(v) ? 202 : 200)),
    write("POST", "POST /v2/services/{ref}/rollback", "deploy", onService((_r, ref, call) => ({ ref, idempotencyKey: call.idempotencyKey }), deployments.rollback)),
    write("POST", "POST /v2/services/{ref}/promote", "deploy", onService((r, ref, call) => ({ ref, to: r.str("to") ?? "", idempotencyKey: call.idempotencyKey }), deployments.promote)),
    // A commit of a service that builds on another server is answered 202 with the handoff (lib/handoff.ts); this stops one.
    { on: "server", method: "POST", pattern: "servers/{server}/handoffs/{id}/cancel", scope: "deploy", run: onBody((_r, call) => ({ id: call.params.id }), handoffs.cancelHandoff) },
    write("POST", "POST /v2/deployments/{id}/cancel", "deploy", onDeployment(deployments.cancel)),
    write("POST", "POST /v2/deployments/{id}/retry", "deploy", onDeployment(deployments.retry)),
    write("POST", "POST /v2/deployments/{id}/approve", "deploy", decide(deployments.approve)),
    write("POST", "POST /v2/deployments/{id}/reject", "deploy", decide(deployments.reject)),

    // Jobs and databases. The identity of a restore is the private key of the backups: it goes to the agent and into no log.
    write("POST", "POST /v2/services/{ref}/runs", "deploy", onService((r, ref, call) => ({ ref, note: r.str("note"), idempotencyKey: call.idempotencyKey }), jobs.runJob)),
    write("POST", "POST /v2/services/{ref}/backups", "deploy", onService((r, ref, call) => ({ ref, note: r.str("note"), idempotencyKey: call.idempotencyKey }), databases.backupDatabase)),
    write("POST", "POST /v2/services/{ref}/restore", "deploy", onService((r, ref, call) => ({
      ref,
      backup: r.str("backup") ?? "",
      identity: r.str("identity") ?? "",
      target: r.str("target"),
      overwrite: r.bool("overwrite"),
      confirm: r.str("confirm"),
      idempotencyKey: call.idempotencyKey,
    }), databases.restoreDatabase)),
    write("POST", "POST /v2/services/{ref}/restore-test", "deploy", onService((r, ref, call) => ({ ref, backup: r.str("backup"), identity: r.str("identity") ?? "", idempotencyKey: call.idempotencyKey }), databases.restoreTest)),
    write("POST", "POST /v2/services/{ref}/verify-key", "deploy", onService((r, ref, call) => ({ ref, identity: r.str("identity") ?? "", backup: r.str("backup"), idempotencyKey: call.idempotencyKey }), databases.verifyKey)),
    write("POST", "POST /v2/services/{ref}/clone", "config", onService((r, ref, call) => ({
      ref,
      from: readRef(r.object<Record<string, unknown>>("from")),
      confirm: r.str("confirm") ?? "",
      backup: r.str("backup"),
      identity: r.str("identity"),
      idempotencyKey: call.idempotencyKey,
    }), databases.cloneDatabase)),
    write("POST", "POST /v2/services/{ref}/rotate-password", "config", onService((r, ref, call) => ({ ref, confirm: r.str("confirm") ?? "", idempotencyKey: call.idempotencyKey }), databases.rotatePassword)),

    // Previews: the environments a template generates.
    write("PUT", "PUT /v2/projects/{project}/environments/{pr}", "deploy", onBody((r, call) => ({
      project: call.params.project,
      name: call.params.pr,
      template: r.str("template"),
      services: r.object<Record<string, DeployRequest>>("services") ?? {},
      idempotencyKey: call.idempotencyKey,
    }), environments.putPreview)),
    write("DELETE", "DELETE /v2/projects/{project}/environments/{pr}", "deploy", onBody((_r, call) => ({ project: call.params.project, name: call.params.pr, idempotencyKey: call.idempotencyKey }), environments.deletePreview)),

    // Notifications: a test makes the agent write on the channels already configured.
    write("POST", "POST /v2/notifications/test", "deploy", onBody(() => undefined, (ctx) => notifications.testNotifications(ctx))),

    // A project's file.
    write("PUT", "PUT /v2/projects/{project}/config", "config", onBody((r, call) => ({
      project: call.params.project,
      content: r.str("content") ?? "",
      baseHash: r.str("base_hash"),
      comment: r.str("comment"),
      force: r.bool("force"),
      idempotencyKey: call.idempotencyKey,
    }), config.putConfig)),
    write("PATCH", "PATCH /v2/projects/{project}/config", "config", onBody((r, call) => ({
      project: call.params.project,
      ops: opsOf(r) ?? [],
      baseHash: r.str("base_hash") ?? "",
      comment: r.str("comment"),
      force: r.bool("force"),
      idempotencyKey: call.idempotencyKey,
    }), config.patchConfig)),
    write("POST", "POST /v2/projects/{project}/config/validate", "config", onBody((r, call) => ({ project: call.params.project, content: r.str("content"), ops: opsOf(r) }), config.validateConfig)),
    write("POST", "POST /v2/projects/{project}/config/versions/{id}/restore", "config", onBody((r, call) => ({
      project: call.params.project,
      version: versionOf(call.params.id),
      baseHash: r.str("base_hash") ?? "",
      comment: r.str("comment"),
      force: r.bool("force"),
      idempotencyKey: call.idempotencyKey,
    }), config.restoreConfig)),
    write("DELETE", "DELETE /v2/projects/{project}", "config", onBody((_r, call) => ({ project: call.params.project, volumes: (call.query.get("volumes") ?? "") as VolumePolicy, idempotencyKey: call.idempotencyKey }), config.deleteProject)),

    // The server's file.
    write("PUT", "PUT /v2/server/config", "config", onBody((r, call) => ({ content: r.str("content") ?? "", baseHash: r.str("base_hash"), comment: r.str("comment"), force: r.bool("force"), idempotencyKey: call.idempotencyKey }), serverConfig.putServerConfig)),
    write("PATCH", "PATCH /v2/server/config", "config", onBody((r, call) => ({ ops: opsOf(r) ?? [], baseHash: r.str("base_hash") ?? "", comment: r.str("comment"), force: r.bool("force"), idempotencyKey: call.idempotencyKey }), serverConfig.patchServerConfig)),
    write("POST", "POST /v2/server/config/validate", "config", onBody((r) => ({ content: r.str("content"), ops: opsOf(r) }), serverConfig.validateServerConfig)),
    write("POST", "POST /v2/server/config/versions/{id}/restore", "config", onBody((r, call) => ({ version: versionOf(call.params.id), baseHash: r.str("base_hash") ?? "", comment: r.str("comment"), force: r.bool("force"), idempotencyKey: call.idempotencyKey }), serverConfig.restoreServerConfig)),

    // What runs on the machine and no file says yet.
    write("POST", "POST /v2/server/observed/{container}/adopt", "config", onBody((r, call) => {
      const ref = r.object<{ project?: unknown; service?: unknown; env?: unknown }>("ref");
      return {
        container: call.params.container,
        ref: { project: typeof ref?.project === "string" ? ref.project : "", service: typeof ref?.service === "string" ? ref.service : "", ...(typeof ref?.env === "string" ? { env: ref.env } : {}) },
        baseHash: r.str("base_hash"),
        comment: r.str("comment"),
        idempotencyKey: call.idempotencyKey,
      } satisfies observed.AdoptInput;
    }, observed.adoptObserved)),

    // Secrets: a value goes in and never comes back.
    write("PUT", "PUT /v2/secrets", "config", onBody((r, call) => ({ scope: r.str("scope") ?? "", set: r.stringMap("set"), unset: r.strings("unset"), idempotencyKey: call.idempotencyKey }), secrets.setSecrets)),
    write("DELETE", "DELETE /v2/secrets", "config", onBody((_r, call) => ({ scope: call.query.get("scope") ?? "", idempotencyKey: call.idempotencyKey }), secrets.deleteSecrets)),
  ];
}

/** A reference written as an object in a body; a field that is not text is empty, and the operation says so. */
const readRef = (o: Record<string, unknown> | undefined): Ref => ({
  project: typeof o?.project === "string" ? o.project : "",
  service: typeof o?.service === "string" ? o.service : "",
  env: typeof o?.env === "string" ? o.env : "",
});

/** A version's number from the path: NaN (refused by the operation) when it is not one. */
const versionOf = (id: string): number => (/^\d{1,9}$/.test(id) ? Number(id) : Number.NaN);

export const SERVER_ROUTES: readonly ServerRoute[] = [...reads(), ...writes()];

// --- Across servers ------------------------------------------------------------------------------------------------------------

/** A route that says something about every server (or about one, from the dashboard's own copy of what it says). */
export interface FleetRoute extends RouteBase {
  on: "fleet";
  /** The route is about the dashboard as a whole: a token limited to some servers does not call it. */
  unrestricted?: boolean;
  run: (token: Pick<ApiToken, "scope" | "servers" | "projects">, call: Call) => Promise<OpResult<unknown>>;
}

export type Route = ServerRoute | FleetRoute;

/** One deployment of the list across servers: the server it ran on, and what the agent says of it. */
export type FleetDeployment = DeploymentSummary & { server: { id: string; name: string } };

export interface DeploymentFilter {
  project?: string;
  service?: string;
  env?: string;
  status?: string;
  limit: number;
}

/** The latest deployments of several servers as one list, newest first, narrowed by the filter. */
export function mergeDeployments(snapshots: readonly { server: { id: string; name: string }; deployments: readonly DeploymentSummary[] }[], filter: DeploymentFilter): FleetDeployment[] {
  const merged = snapshots.flatMap((s) =>
    s.deployments
      .filter((d) => (filter.project === undefined || d.project === filter.project) && (filter.service === undefined || d.service === filter.service) && (filter.env === undefined || d.env === filter.env) && (filter.status === undefined || d.status === filter.status))
      .map((d) => ({ ...d, server: { id: s.server.id, name: s.server.name } })),
  );
  return merged.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, filter.limit);
}
