import "server-only";
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { Agent, fetch as undiciFetch } from "undici";
import { conventions, endpoints, type EndpointKey, type ParamsOf, type QueryOf, type RequestOf, type ResponseOf } from "@/contract/endpoints";
import type { AgentUpdate, AgentUpdateParams, ArtifactParams, ArtifactResult, DashboardBackup, DashboardBackupParams, ErrorBody, Page } from "@/contract/types";
import { AgentError, EtagCache, SseParser, parseErrorBody, queryString, scrub } from "@/lib/agent-core";
import { RelayError, relayFetch } from "@/lib/relay";
import { newNonce, sign } from "@/lib/sign";
import type { ServerCredentials } from "@/lib/servers";

// The client of the agent API v2. The table of endpoints (contract/endpoints.ts, generated from the agent's Go types) is the
// only description of a route: `get` and `send` take its keys, and what goes in and what comes out is typed by it. This file
// is the transport: the bearer token for reads, the HMAC signature of writes, the direct connection (mutual TLS) or the relay.

const REQUEST_TIMEOUT_MS = 10_000;

/** Endpoints that take longer than an ordinary request: the engine measures every layer, a restart waits for the stop timeout, a database is probed through a throwaway container. */
const TIMEOUT_MS: Partial<Record<EndpointKey, number>> = {
  "GET /v2/system/disk": 35_000,
  "POST /v2/services/{ref}/actions": 60_000,
  "POST /v2/services/{ref}/deployments": 30_000,
  "POST /v2/services/{ref}/rollback": 30_000,
  "POST /v2/services/{ref}/promote": 30_000,
  "POST /v2/services/{ref}/verify-key": 70_000,
  "POST /v2/services/{ref}/restore-test": 70_000,
  "POST /v2/services/{ref}/restore": 70_000,
  "POST /v2/services/{ref}/clone": 70_000,
  "POST /v2/services/{ref}/rotate-password": 70_000,
  "POST /v2/server/proxy/enable": 200_000,
  "POST /v2/system/cleanup": 310_000,
  "GET /v2/server/backups": 30_000,
  "POST /v2/server/backups": 610_000,
  "POST /v2/server/backups/restore": 610_000,
  "POST /v2/notifications/test": 30_000,
  "POST /v2/sites/visit": 30_000,
  "POST /v2/connections/{type}/{name}/test": 30_000,
  "GET /v2/services/{ref}/backups": 30_000,
  "GET /v2/services/{ref}/live": 30_000,
  "GET /v2/services/{ref}/logs/search": 30_000,
  "GET /v2/server/postgres": 30_000,
  "POST /v2/server/postgres/update": 200_000,
  "GET /v2/server/mysql": 30_000,
  "POST /v2/server/mysql/update": 70_000,
  "POST /v2/server/postgres/upgrade": 70_000,
  "POST /v2/server/postgres/revert": 200_000,
  "DELETE /v2/server/postgres/previous": 200_000,
};

type Spec<K extends EndpointKey> = (typeof endpoints)[K];

/** The endpoints a read takes: a GET that answers JSON. */
export type GetKey = {
  [K in EndpointKey]: Spec<K>["method"] extends "GET" ? (Spec<K>["stream"] extends true ? never : "rawResponse" extends keyof Spec<K> ? never : K) : never;
}[EndpointKey];

/** The endpoints a write takes: signed, JSON in and out. The artifact transfer has its own methods. */
export type SendKey = {
  [K in EndpointKey]: Spec<K>["method"] extends "GET" ? never : Spec<K>["auth"] extends "signed" ? ("rawRequest" extends keyof Spec<K> ? never : "rawResponse" extends keyof Spec<K> ? never : K) : never;
}[EndpointKey];

/** The server-sent event streams. */
export type StreamKey = { [K in EndpointKey]: Spec<K>["stream"] extends true ? K : never }[EndpointKey];

/** The endpoints whose answer is a page of items. */
export type PageKey = { [K in GetKey]: ResponseOf<K> extends Page<unknown> ? K : never }[GetKey];

/** The item of a page endpoint. */
export type ItemOf<K extends PageKey> = ResponseOf<K> extends Page<infer I> ? I : never;

type ParamsOpt<K extends EndpointKey> = [keyof ParamsOf<K>] extends [never] ? { params?: undefined } : { params: ParamsOf<K> };
type QueryOpt<K extends EndpointKey> = [QueryOf<K>] extends [undefined] ? { query?: undefined } : Partial<QueryOf<K>> extends QueryOf<K> ? { query?: QueryOf<K> } : { query: QueryOf<K> };
type BodyOpt<K extends EndpointKey> = [RequestOf<K>] extends [undefined] ? { body?: undefined } : Partial<RequestOf<K>> extends RequestOf<K> ? { body?: RequestOf<K> } : { body: RequestOf<K> };

interface CallOptions {
  signal?: AbortSignal;
  /** Overrides the endpoint's timeout; ignored when a signal is given. */
  timeoutMs?: number;
}

/** What a read takes: the path parameters and the query the endpoint declares. */
export type GetOptions<K extends EndpointKey> = ParamsOpt<K> & QueryOpt<K> & CallOptions & { fresh?: boolean };

/** What a write takes. A write carries an idempotency key: a repeat of the same call is answered with the recorded answer, not run twice. */
export type SendOptions<K extends EndpointKey> = ParamsOpt<K> &
  QueryOpt<K> &
  BodyOpt<K> &
  CallOptions & {
    /** The key of this attempt; make one per intended action and reuse it on a retry. Absent: a new one is made. */
    idempotencyKey?: string;
    /** Values the body carries that must never show in an error (a secret being written). */
    redact?: string[];
  };

export type StreamOptions<K extends EndpointKey> = ParamsOpt<K> & QueryOpt<K> & { signal?: AbortSignal; lastEventId?: string | number };

/** One frame of a stream, its data parsed. */
export interface Frame<K extends StreamKey> {
  /** The `id:` of the frame: the sequence number to resume from. */
  id?: string;
  event: string;
  data: ResponseOf<K>;
}

/** What it takes to talk to an agent. */
export type AgentConnection = Pick<ServerCredentials, "url" | "token" | "deploySecret" | "caCert" | "clientCert" | "clientKey">;

/** How requests reach the agent: over a connection pool to its URL, or over the connection it opened to this dashboard. */
export type AgentRoute = Agent | { relayServerId: string };

// One connection pool and one ETag cache per server and TLS configuration. The key includes updatedAt so editing a server's
// certificates takes effect at once.
const dispatchers = new Map<string, Agent>();
const etags = new Map<string, EtagCache>();

function newDispatcher(c: AgentConnection): Agent {
  return new Agent({
    connect: { ca: c.caCert ?? undefined, cert: c.clientCert ?? undefined, key: c.clientKey ?? undefined },
  });
}

/** The client for a registered server, reusing its connection pool and its answers' ETags. */
export function agentFor(s: ServerCredentials, actor = "dashboard"): AgentClient {
  const key = `${s.id}:${s.updatedAt}`;
  let cache = etags.get(key);
  if (!cache) {
    for (const k of etags.keys()) if (k.startsWith(`${s.id}:`)) etags.delete(k);
    cache = new EtagCache();
    etags.set(key, cache);
  }
  // A machine that connects out has no address to open a pool to: its requests go over its relay connection.
  if (s.transport === "relay") return new AgentClient(s, { relayServerId: s.id }, actor, cache);
  let agent = dispatchers.get(key);
  if (!agent) {
    for (const [k, old] of dispatchers) {
      if (k.startsWith(`${s.id}:`)) {
        void old.close();
        dispatchers.delete(k);
      }
    }
    agent = newDispatcher(s);
    dispatchers.set(key, agent);
  }
  return new AgentClient(s, agent, actor, cache);
}

/**
 * Runs `run` with a client made of exactly these credentials (the old or the new ones of a rotation, not what is cached):
 * no ETag cache, and a connection pool of its own, closed after.
 */
export async function withAgent<T>(c: AgentConnection & Pick<ServerCredentials, "id" | "transport">, actor: string, run: (client: AgentClient) => Promise<T>): Promise<T> {
  if (c.transport === "relay") return run(new AgentClient(c, { relayServerId: c.id }, actor));
  const dispatcher = newDispatcher(c);
  try {
    return await run(new AgentClient(c, dispatcher, actor));
  } finally {
    await dispatcher.close();
  }
}

/** Checks that an agent answers with these credentials, using a throwaway connection pool. Used before a server is saved. */
export async function probeAgent(c: AgentConnection): Promise<void> {
  const dispatcher = newDispatcher(c);
  try {
    await new AgentClient(c, dispatcher).get("GET /v2/info", {});
  } finally {
    await dispatcher.close();
  }
}

/** Reads the code and message of an error's cause, where Node puts socket and TLS failures. */
function causeOf(err: unknown): { code?: string; message?: string } {
  if (!(err instanceof Error) || typeof err.cause !== "object" || err.cause === null) return {};
  const { cause } = err;
  return {
    code: "code" in cause && typeof cause.code === "string" ? cause.code : undefined,
    message: "message" in cause && typeof cause.message === "string" ? cause.message : undefined,
  };
}

/** Turns a network failure into something an operator can act on. */
function describeNetworkError(err: unknown): string {
  const cause = causeOf(err);
  switch (cause.code) {
    case "ECONNREFUSED":
      return "connection refused";
    case "ENOTFOUND":
      return "host not found";
    case "ETIMEDOUT":
    case "UND_ERR_CONNECT_TIMEOUT":
      return "timed out";
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
      return "TLS certificate not trusted (add the agent's CA certificate)";
    case "ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED":
    case "ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE":
      return "the agent requires a client certificate";
  }
  if (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError")) return "timed out";
  return cause.message ?? (err instanceof Error ? err.message : String(err));
}

/** The path of an endpoint with its parameters filled in and escaped, by the generated `pathOf`'s rule. */
function fill(key: EndpointKey, params: unknown): string {
  const values = (params ?? {}) as Record<string, string>;
  return endpoints[key].path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(values[name] ?? ""));
}

interface Wire {
  method: string;
  /** The request URI as it is sent and signed: path and query. */
  uri: string;
  signed: boolean;
  body?: string;
  /** A body too large to hold in memory (an artifact archive). The signature covers the request without a body: what the body is, is in the signed query. */
  stream?: Readable;
  /** What a streamed body is, when not an archive. */
  contentType?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  redact?: string[];
}

/** A client for one agent. Create it per request: it holds no state of its own besides the shared ETag cache. */
export class AgentClient {
  constructor(
    private readonly server: AgentConnection,
    private readonly via: AgentRoute,
    /** Who the agent's audit log names for what this client does: "dashboard", or "token:<name>" for an API token. */
    readonly actor = "dashboard",
    private readonly cache?: EtagCache,
  ) {}

  /** The secrets this client holds: no error that leaves it may carry one. */
  private secrets(extra: readonly string[] = []): string[] {
    return [this.server.token, this.server.deploySecret ?? "", ...extra];
  }

  /** One request over this client's route; non-2xx answers become AgentError. */
  private async exchange(w: Wire): Promise<Response> {
    const headers: Record<string, string> = { ...w.headers };
    if (w.signed) {
      if (!this.server.deploySecret) throw new AgentError(403, "this server has no deploy secret", { error: "this server has no deploy secret", code: "forbidden" });
      const ts = Math.floor(Date.now() / 1000);
      const nonce = newNonce();
      headers["X-Keelson-Timestamp"] = String(ts);
      headers["X-Keelson-Nonce"] = nonce;
      headers["X-Keelson-Signature"] = sign(this.server.deploySecret, ts, nonce, w.method, w.uri, w.body ?? "");
      headers["X-Keelson-Actor"] = this.actor;
    } else {
      headers.Authorization = `Bearer ${this.server.token}`;
    }
    if (w.body !== undefined) headers["Content-Type"] = "application/json";
    if (w.stream) headers["Content-Type"] = w.contentType ?? "application/x-tar";

    let res: Response;
    try {
      res = await this.transport(w, headers);
    } catch (err) {
      if (err instanceof AgentError) throw err;
      const secrets = this.secrets(w.redact);
      if (err instanceof RelayError) throw new AgentError(err.status, scrub(err.status === 0 ? `cannot reach the agent: ${err.message}` : err.message, secrets));
      throw new AgentError(0, scrub(`cannot reach the agent: ${describeNetworkError(err)}`, secrets));
    }
    if (res.ok || res.status === 304) return res;
    let message = `the agent answered ${res.status}`;
    let body: ErrorBody | undefined;
    try {
      body = parseErrorBody(await res.json());
      if (body) message = body.error;
    } catch {
      /* keep the generic message: a proxy's page, an empty body */
    }
    const secrets = this.secrets(w.redact);
    throw new AgentError(res.status, scrub(message, secrets), body && { ...body, error: scrub(body.error, secrets) });
  }

  private async transport(w: Wire, headers: Record<string, string>): Promise<Response> {
    if ("relayServerId" in this.via) {
      // An archive goes down the relay as a stream the machine fetches itself (a machine that cannot is told to update).
      return relayFetch(this.via.relayServerId, { method: w.method, path: w.uri, headers, body: w.body, stream: w.stream, signal: w.signal });
    }
    // undici and the DOM declare the same Response with different types.
    // An agent never redirects: following one would let a compromised or misconfigured agent bounce signed requests to
    // other hosts (SSRF), so a redirect is an error, as it already is for the relay and the enrolment.
    return (await undiciFetch(this.server.url + w.uri, {
      method: w.method,
      headers,
      body: w.stream ?? w.body,
      // A streamed request body must say so.
      ...(w.stream ? { duplex: "half" } : {}),
      dispatcher: this.via,
      redirect: "error",
      signal: w.signal,
    } as Parameters<typeof undiciFetch>[1])) as unknown as Response;
  }

  private signalFor(key: EndpointKey, o: CallOptions): AbortSignal {
    return o.signal ?? AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS[key] ?? REQUEST_TIMEOUT_MS);
  }

  /**
   * Reads an endpoint. The answer's ETag is kept, and the next read of the same address asks `If-None-Match`: a 304 returns
   * the answer kept, so a page that reads what has not changed costs the agent a hash and no body. `fresh` skips the cache.
   */
  async get<K extends GetKey>(key: K, opts: GetOptions<K>): Promise<ResponseOf<K>> {
    const uri = fill(key, opts.params) + queryString(opts.query);
    const known = opts.fresh ? undefined : this.cache?.get(uri);
    const res = await this.exchange({
      method: "GET",
      uri,
      signed: false,
      signal: this.signalFor(key, opts),
      ...(known ? { headers: { [conventions.ifNoneMatchHeader]: known.etag } } : {}),
    });
    if (res.status === 304) {
      if (!known) throw new AgentError(502, "the agent answered 304 to a request that carried no ETag");
      return JSON.parse(known.body) as ResponseOf<K>;
    }
    const text = await res.text();
    const etag = res.headers.get(conventions.etagHeader);
    if (etag) this.cache?.set(uri, etag, text);
    return (text === "" ? undefined : JSON.parse(text)) as ResponseOf<K>;
  }

  /** Writes through a signed request. The idempotency key is generated when none is given. */
  async send<K extends SendKey>(key: K, opts: SendOptions<K>): Promise<ResponseOf<K>> {
    const spec = endpoints[key];
    const res = await this.exchange({
      method: spec.method,
      uri: fill(key, opts.params) + queryString(opts.query),
      signed: true,
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
      headers: { [conventions.idempotencyKeyHeader]: opts.idempotencyKey ?? randomUUID() },
      signal: this.signalFor(key, opts),
      redact: opts.redact,
    });
    const text = await res.text();
    return (text === "" ? undefined : JSON.parse(text)) as ResponseOf<K>;
  }

  /** Public endpoint: true when the agent answers. */
  async healthy(): Promise<boolean> {
    try {
      const res = await this.exchangePublic("GET /v2/health", AbortSignal.timeout(4000));
      await res.body?.cancel();
      return res.ok;
    } catch {
      return false;
    }
  }

  private async exchangePublic(key: EndpointKey, signal: AbortSignal): Promise<Response> {
    const uri = fill(key, undefined);
    if ("relayServerId" in this.via) return relayFetch(this.via.relayServerId, { method: "GET", path: uri, headers: {}, signal });
    return (await undiciFetch(this.server.url + uri, { dispatcher: this.via, redirect: "error", signal })) as unknown as Response;
  }

  /** Opens a stream and returns the raw response, for relaying to the browser. `lastEventId` resumes after the last frame seen. */
  async stream<K extends StreamKey>(key: K, opts: StreamOptions<K>): Promise<Response> {
    return this.exchange({
      method: "GET",
      uri: fill(key, opts.params) + queryString(opts.query),
      signed: false,
      signal: opts.signal,
      headers: { Accept: "text/event-stream", ...(opts.lastEventId === undefined ? {} : { [conventions.lastEventIdHeader]: String(opts.lastEventId) }) },
    });
  }

  /**
   * Opens a stream and returns its frames, parsed, until it ends or the signal aborts: the request is made before this
   * returns, so a failure to connect is a rejection here and not a surprise in the first read. A frame that is not JSON is
   * skipped: one bad frame does not end a stream that lives for days. Reconnection with resume is `follow`
   * (lib/agent-follow.ts).
   */
  async events<K extends StreamKey>(key: K, opts: StreamOptions<K>): Promise<AsyncGenerator<Frame<K>>> {
    const res = await this.stream(key, opts);
    return frames<K>(res);
  }

  /** The Prometheus text of the server. */
  async metrics(): Promise<string> {
    const res = await this.exchange({ method: "GET", uri: fill("GET /v2/metrics", undefined), signed: false, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    return res.text();
  }

  /** Streams an artifact out of this server: the response body is the archive, to be piped and never held in memory. */
  async exportArtifact(params: ArtifactParams, signal?: AbortSignal): Promise<Response> {
    return this.exchange({
      method: "POST",
      uri: fill("POST /v2/artifacts/export", undefined),
      signed: true,
      body: JSON.stringify(params),
      headers: { [conventions.idempotencyKeyHeader]: randomUUID() },
      signal,
    });
  }

  /** Streams an archive into this server (a build handed over by another one). The signed query names it, and the agent checks the body against its sha256. */
  async importArtifact(params: ArtifactParams, archive: Readable, signal?: AbortSignal): Promise<ArtifactResult> {
    const res = await this.exchange({
      method: "PUT",
      uri: fill("PUT /v2/artifacts/import", undefined) + queryString(params),
      signed: true,
      stream: archive,
      signal,
    });
    return (await res.json()) as ArtifactResult;
  }

  /** Streams a gzipped copy of this dashboard's data into the agent, which encrypts and stores it; the signed query says what it hashes to. */
  async storeDashboardBackup(params: DashboardBackupParams, copy: Readable, signal?: AbortSignal): Promise<DashboardBackup> {
    const res = await this.exchange({
      method: "PUT",
      uri: fill("PUT /v2/server/dashboard-backup", undefined) + queryString(params),
      signed: true,
      stream: copy,
      contentType: endpoints["PUT /v2/server/dashboard-backup"].rawRequest,
      signal,
    });
    return (await res.json()) as DashboardBackup;
  }

  /**
   * Streams the agent binary for this server's platform into it, to replace the agent that runs (the host's updater installs it
   * and restarts the agent; see `AgentUpdateParams`). The signed query says which release it is and what it hashes to, and the
   * agent checks the body against that. The answer is the update as it stands: `running`, to be followed with GET /v2/server/update.
   */
  async updateAgent(params: AgentUpdateParams, binary: Readable, signal?: AbortSignal): Promise<AgentUpdate> {
    const res = await this.exchange({
      method: "PUT",
      uri: fill("PUT /v2/server/update", undefined) + queryString(params),
      signed: true,
      stream: binary,
      contentType: endpoints["PUT /v2/server/update"].rawRequest,
      signal,
    });
    return (await res.json()) as AgentUpdate;
  }
}

/** The frames of a stream response, their data parsed; the body is released when the consumer stops. */
async function* frames<K extends StreamKey>(res: Response): AsyncGenerator<Frame<K>> {
  if (!res.body) return;
  const parser = new SseParser();
  const decoder = new TextDecoder();
  // undici and the DOM declare the same web stream with different types.
  const reader = (res.body as unknown as ReadableStream<Uint8Array>).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
        let data: ResponseOf<K>;
        try {
          data = JSON.parse(frame.data) as ResponseOf<K>;
        } catch {
          continue;
        }
        yield { ...(frame.id === undefined ? {} : { id: frame.id }), event: frame.event, data };
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** The pages of a list endpoint, following the cursor, as an async iterator of items. */
export async function* pages<K extends PageKey>(client: AgentClient, key: K, opts: GetOptions<K>): AsyncGenerator<ItemOf<K>> {
  let cursor: string | undefined;
  for (;;) {
    const query = { ...(opts.query as object | undefined), ...(cursor === undefined ? {} : { cursor }) };
    const page = (await client.get(key, { ...opts, query } as unknown as GetOptions<K>)) as Page<ItemOf<K>>;
    yield* page.items;
    if (!page.next) return;
    cursor = page.next;
  }
}

/** Every item of a list endpoint; `max` bounds what is collected so a runaway list cannot fill the memory (the default is 5000). */
export async function all<K extends PageKey>(client: AgentClient, key: K, opts: GetOptions<K>, max = 5000): Promise<ItemOf<K>[]> {
  const items: ItemOf<K>[] = [];
  for await (const item of pages(client, key, opts)) {
    items.push(item);
    if (items.length >= max) break;
  }
  return items;
}
