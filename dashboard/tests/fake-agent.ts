import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { conventions, endpoints, type EndpointKey, type ParamsOf, type RequestOf, type ResponseOf } from "@/contract/endpoints";
import type {
  AgentUpdate,
  ArtifactParams,
  ArtifactResult,
  Capabilities,
  ChannelResult,
  ConfigDocument,
  ConfigOutcome,
  ConfigVersion,
  ConnectionTestResult,
  ConnectionView,
  Deployment,
  DeploymentSummary,
  ErrorBody,
  ErrorCode,
  Environment,
  EnvironmentResult,
  Event,
  HostHealth,
  Backup,
  JobRun,
  KeyCheck,
  Live,
  PostgresStatus,
  Proof,
  ProxyEnableResult,
  ProxyStatus,
  RestoreTest,
  LogLine,
  Issue,
  NotificationRecord,
  Observed,
  Page,
  Ref,
  SecretInfo,
  ServerEvent,
  ServerRestart,
  ServiceView,
  Step,
  StepName,
  Traffic,
  TrafficPoint,
  TrafficRange,
  DatabaseOverview,
  ExploreCell,
  ExploreColumn,
  ExploreRows,
} from "@/contract/types";
import { sign } from "@/lib/sign";
import { comparePlain, plainVersion } from "@/lib/updater-core";
import { HOUR, MIN, NOW, ago, environment, info, iso, project, service, system } from "./fixtures";

// One in-memory agent for every test that talks to one: it implements the endpoint table (contract/endpoints.ts) for what the
// dashboard needs, over real HTTP, with the transport's own rules (bearer reads, signed writes with a replay window, ETags,
// cursors, idempotency keys, server-sent events with Last-Event-ID and resync). Every answer is built from the generated types,
// so the compiler checks the shapes. It is seeded with a project of three services, a gated staging service, deployments with
// steps and events, secret names, a connection and the configuration documents.

type PathParams = Record<string, string>;

export interface Call<K extends EndpointKey> {
  params: ParamsOf<K> & PathParams;
  query: URLSearchParams;
  body: RequestOf<K>;
  /** Who the signed request says it is. */
  actor: string;
}

type Handler<K extends EndpointKey> = (call: Call<K>) => ResponseOf<K> | Promise<ResponseOf<K>>;
type Handlers = { [K in EndpointKey]?: Handler<K> };

/** A failure the handlers raise: it is answered as the agent answers it. */
export class Fail extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly extra: Pick<ErrorBody, "issues" | "hash" | "reason"> = {},
  ) {
    super(message);
  }
}

/** The name of the preview of a path's pull request. Like the agent, it takes the number alone. */
function previewOf(pr: string): string {
  if (!/^[1-9]\d*$/.test(pr)) throw new Fail("invalid", "the pull request is a number");
  return `pr-${pr}`;
}

const STATUS: Record<ErrorCode, number> = { invalid: 400, unauthorized: 401, forbidden: 403, not_found: 404, changed: 409, busy: 409, conflict: 409, unavailable: 503, internal: 500 };

export interface RecordedRequest {
  method: string;
  uri: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: string;
  status: number;
}

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 32);
const keyOf = (r: Ref): string => `${r.project}/${r.service}@${r.env}`;
const sameRef = (a: Ref, b: Ref): boolean => keyOf(a) === keyOf(b);
const refOf = (r: Ref): Ref => ({ project: r.project, service: r.service, env: r.env });

const STEP_NAMES: StepName[] = ["source", "build", "activate", "verify", "live"];
const steps = (status: "done" | "pending"): Step[] => STEP_NAMES.map((name) => ({ name, status, ...(status === "done" ? { started_at: ago(10 * MIN), finished_at: ago(9 * MIN) } : {}) }));

const PROJECT_FILE = `name: shop
services:
  web:
    image: ghcr.io/acme/web
  worker:
    image: ghcr.io/acme/worker
  db:
    kind: database
`;

const SERVER_FILE = `name: fake-1\n`;

/** The shared PostgreSQL of the platform. */
const POSTGRES: PostgresStatus = {
  exists: true, state: "running", running: true, container: "keelson-postgres", image: "postgres:16-alpine", major: 16, server_version: "16.4", size_bytes: 0, volume: "keelson-postgres-data",
  network: "keelson", host: "keelson-postgres", port: 5442, memory_bytes: 536870912, settings_current: true, databases: [],
};

export interface FakeAgentOptions {
  name?: string;
  /** The deployments finish by themselves (the default); false leaves them running, for tests of cancelling. */
  autoFinish?: boolean;
  token?: string;
  deploySecret?: string;
}

export class FakeAgent {
  readonly token: string;
  readonly deploySecret: string;
  readonly requests: RecordedRequest[] = [];

  // State, mutable by the tests.
  readonly state = {
    info: info({ name: "fake-1" }),
    system: system(),
    /** What the machine reports about itself: everything fine until a test says otherwise. */
    health: { checked_at: ago(MIN), checks: [{ id: "reboot", category: "system", title: "Restart needed", status: "ok", detail: "No update is waiting for a restart." }] } as HostHealth,
    projects: [
      project({
        environments: [environment({ name: "production", services: ["web", "worker", "db"] }), environment({ name: "staging", services: ["web"], gate: "manual" })],
        services: [
          service({ service: "web", version: "v2" }),
          service({ service: "worker", version: "v2", state: "live", last_deployment: undefined }),
          service({ service: "db", kind: "database", version: "16", database: { engine: "postgres", managed: true, has_password: true } }),
          service({ env: "staging", service: "web", version: "v3", gate: "manual", state: "live" }),
        ],
        hash: hashOf(PROJECT_FILE),
        applied_hash: hashOf(PROJECT_FILE),
      }),
    ],
    deployments: [] as Deployment[],
    deploymentEvents: new Map<string, Event[]>(),
    secrets: { shop: [{ name: "DATABASE_URL", scope: "shop", updated_at: iso(NOW - 2 * HOUR) }, { name: "SESSION_KEY", scope: "shop", updated_at: iso(NOW - 3 * HOUR) }] as SecretInfo[] },
    connections: [{ name: "ops", type: "telegram", defined: true, fields: { chat_id: "42" }, secrets_set: ["token"], missing: [], updated_at: iso(NOW - HOUR), fingerprint: "fp-ops", used_by: [] }] as ConnectionView[],
    configs: { server: { content: SERVER_FILE, version: 1 }, projects: { shop: { content: PROJECT_FILE, version: 1 } } as Record<string, { content: string; version: number }> },
    /** The artifacts this agent holds, by `project/service@env` and version: what an export gives and an import adds. A build-only service puts its image here when its build succeeds. */
    artifacts: new Map<string, { data: Buffer }>(),
    /** Every deployment asked for is refused like this (the agent's own refusal). */
    deployRefusal: undefined as { code: ErrorCode; message: string } | undefined,
    /** An import is refused with this reason (the agent's `conflict`). */
    importRefusal: undefined as string | undefined,
    /** An export announces this checksum instead of the archive's own: a transfer that was corrupted. */
    exportChecksum: undefined as string | undefined,
    /** An export takes this long to begin answering: the time in which a transfer can be cancelled. */
    exportDelayMs: 0,
    /** An export leaves out its checksum header. */
    exportWithoutChecksum: false,
    /** The restart of the machine (GET, PUT, DELETE /v2/server/restart); `supported: false` is an agent from before it. */
    restart: { supported: true, view: { available: true, state: "idle" } as ServerRestart },
    /**
     * The host's updater, as the agent reports it (GET /v2/server/update) and takes a binary (PUT). An accepted binary goes through
     * the phases one look at a time, the way a run is followed: every GET after the PUT moves it on, and it ends as `outcome` says.
     */
    update: {
      /** false: an agent from before the updater, which answers 404 to both routes. */
      supported: true,
      /** false: the updater is not installed on the host: GET says so and PUT is refused (conflict). */
      available: true,
      /** How an accepted update ends: the new version runs, it fails (nothing was changed), it goes back to the previous version, or it never settles. */
      outcome: "succeed" as "succeed" | "fail" | "roll_back" | "stall",
      status: { state: "idle" } as Omit<AgentUpdate, "available">,
      /** What every accepted PUT carried, in order. */
      received: [] as { version: string; sha256: string; bytes: number; contentType: string | undefined }[],
    },
    /**
     * The proxy's set-up (GET /v2/server/proxy/status, POST /v2/server/proxy/enable). `supported: false` is an agent from before
     * them (404 to both); `refusal` makes enabling fail the way the agent fails it; an accepted enable starts the agent's Caddy.
     */
    proxySetup: {
      supported: true,
      status: { configured: true, admin: "http://127.0.0.1:2019", answering: true, managed: false } as ProxyStatus,
      refusal: undefined as { code: ErrorCode; reason: ErrorBody["reason"]; message: string } | undefined,
      /** What every accepted enable did, in order. */
      enabled: [] as ProxyEnableResult[],
    },
    /** What POST /v2/notifications/test answers, and the records of GET /v2/notifications/history (newest first). */
    notificationTest: [] as ChannelResult[],
    notificationHistory: [] as NotificationRecord[],
    /** What the test of a connection answers. */
    connectionTest: { ok: true } as ConnectionTestResult,
    /** What a service's log stream replays, whatever the service. */
    logs: [] as LogLine[],
    /** What GET /v2/server/observed lists: the containers Keelson shows and does not manage. */
    observed: [] as Observed[],
    /** The runs of jobs and databases (backups, restores, clones), newest first. */
    runs: [] as JobRun[],
    /** The backups of each database by its reference ("project/service@env"), newest first. */
    backups: {} as Record<string, Backup[]>,
    restoreTests: [] as RestoreTest[],
    proofs: [] as Proof[],
    /** What GET /v2/services/{ref}/live answers. */
    live: { server_version: "16.4", size_bytes: 8_400_000, client_image: "postgres:16-alpine" } as Live,
    /** The one age secret key that opens the backups; absent: every key does. */
    acceptedKey: undefined as string | undefined,
    capabilities: {
      capabilities: [
        { family: "kind", name: "container", state: "I", summary: "A container." },
        { family: "kind", name: "static", state: "I", summary: "Static files." },
        { family: "kind", name: "function", state: "R", summary: "Serverless functions." },
        { family: "trigger", name: "push", state: "I", summary: "A push to a branch." },
      ],
      connection_types: [
        { name: "telegram", summary: "A Telegram bot.", scope: "agent", fields: [{ name: "token", secret: true, required: true, kind: "string" }, { name: "chat_id", secret: false, required: true, kind: "string" }], slots: ["notify"], probe: true },
      ],
      events: ["deployment.succeeded", "deployment.failed", "service.down", "service.recovered", "job.failed"],
    } as Capabilities,
  };

  /** The versions each configuration file has had, oldest first, by scope ("server" or a project's name). */
  readonly configHistory: Record<string, ConfigVersion[]> = {};

  private seq = 0;
  private readonly log: ServerEvent[] = [];
  private readonly streams = new Set<{ res: ServerResponse; filter: URLSearchParams }>();
  private readonly idempotent = new Map<string, { status: number; body: string }>();
  private resyncNext = false;
  /** How far the update that was accepted has gone: one phase per look. */
  private updatePhase = 0;
  private down = false;
  private autoFinishDeployments: boolean;
  private readonly server: Server;

  private constructor(opts: FakeAgentOptions) {
    this.token = opts.token ?? "read-token";
    this.deploySecret = opts.deploySecret ?? "deploy-secret";
    this.autoFinishDeployments = opts.autoFinish ?? true;
    if (opts.name) this.state.info = { ...this.state.info, name: opts.name };
    this.seedDeployments();
    this.server = createServer((req, res) => void this.serve(req, res));
  }

  static async start(opts: FakeAgentOptions = {}): Promise<FakeAgent> {
    const agent = new FakeAgent(opts);
    await new Promise<void>((resolve) => agent.server.listen(0, "127.0.0.1", resolve));
    return agent;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** What a client needs to talk to this agent. */
  connection() {
    return { url: this.url, token: this.token, deploySecret: this.deploySecret, caCert: null, clientCert: null, clientKey: null };
  }

  async close(): Promise<void> {
    this.dropStreams();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  // --- Controls for tests ---------------------------------------------------------------------------------------------

  /** Whether deployments finish by themselves; false leaves them running. */
  autoFinish(on: boolean): void {
    this.autoFinishDeployments = on;
  }

  /** Ends a running or pending deployment as the agent would: for the tests of a build that fails, or is cancelled, or ends after a while. */
  settle(id: string, status: Deployment["status"], error?: string): void {
    this.finish(this.deploymentOf(id), status, error);
  }

  /** Answers 503 to everything while true: an agent that is down but reachable. */
  setDown(down: boolean): void {
    this.down = down;
  }

  /** Cuts every open event stream, as a network drop does. */
  dropStreams(): void {
    for (const s of this.streams) s.res.destroy();
    this.streams.clear();
  }

  /** The next stream that connects starts with a resync, as when the agent forgot what the client missed. */
  forceResyncOnNextConnect(): void {
    this.resyncNext = true;
  }

  get streamCount(): number {
    return this.streams.size;
  }

  get lastEventSeq(): number {
    return this.seq;
  }

  /** Records an event, and tells every stream that wants it. */
  emit(type: ServerEvent["type"], ref: Partial<Ref> = {}, data?: unknown, deploymentId?: string): ServerEvent {
    const event: ServerEvent = { seq: ++this.seq, time: iso(Date.now()), type, project: ref.project ?? "", service: ref.service ?? "", env: ref.env ?? "", ...(deploymentId ? { deployment_id: deploymentId } : {}), ...(data === undefined ? {} : { data }) };
    this.log.push(event);
    this.state.info = { ...this.state.info, last_event_seq: this.seq };
    for (const s of this.streams) if (wanted(s.filter, event)) this.frame(s.res, event.seq, event.type, event);
    return event;
  }

  /** Sends the frame the agent writes before it ends a stream it cannot go on with. */
  sendStreamError(): void {
    for (const s of this.streams) s.res.write('event: error\ndata: {"error":"stream interrupted"}\n\n');
  }

  /** Sends a resync frame to the streams that are open. */
  resync(): void {
    const event: ServerEvent = { seq: this.seq, time: iso(Date.now()), type: "resync", project: "", service: "", env: "" };
    for (const s of this.streams) this.frame(s.res, event.seq, "resync", event);
  }

  find(project: string, service: string, env = "production"): ServiceView {
    const found = this.state.projects.find((p) => p.name === project)?.services.find((s) => sameRef(s, { project, service, env }));
    if (!found) throw new Error(`no service ${project}/${service}@${env}`);
    return found;
  }

  /** The recorded requests that changed something. */
  get writes(): RecordedRequest[] {
    return this.requests.filter((r) => r.method !== "GET");
  }

  // --- The transport -------------------------------------------------------------------------------------------------

  private frame(res: ServerResponse, id: number, event: string, data: unknown): void {
    res.write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    const body = raw.toString("utf8");
    const uri = req.url ?? "/";
    const url = new URL(uri, "http://fake");
    const record: RecordedRequest = { method: req.method ?? "GET", uri, path: url.pathname, headers: req.headers, body, status: 0 };
    this.requests.push(record);
    const answer = (status: number, payload: string, headers: Record<string, string> = {}): void => {
      record.status = status;
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(payload);
    };
    const fail = (code: ErrorCode, message: string, extra: Pick<ErrorBody, "issues" | "hash" | "reason"> = {}): void => answer(STATUS[code], JSON.stringify({ error: message, code, ...extra } satisfies ErrorBody));

    try {
      if (this.down) return fail("unavailable", "the agent is not available");
      const matched = this.match(record.method, url.pathname);
      if (!matched) return fail("not_found", "not found");
      const { key, params } = matched;
      const spec = endpoints[key];
      let actor = "";
      if (spec.auth === "read") {
        if (req.headers.authorization !== `Bearer ${this.token}`) return fail("unauthorized", "unauthorized");
      } else if (spec.auth === "signed") {
        // An archive is the body of an import and is not covered by the signature: what it is, is in the signed query.
        const refusal = this.verifySigned(req, record, "rawRequest" in spec ? "" : body);
        if (refusal) return fail("unauthorized", refusal);
        actor = String(req.headers["x-keelson-actor"] ?? "");
      }
      if (key === "POST /v2/artifacts/export" || key === "PUT /v2/artifacts/import") {
        record.body = key === "PUT /v2/artifacts/import" ? `<${raw.length} bytes>` : body;
        return this.artifact(key, url, body, raw, record, res, answer, fail);
      }
      if (key === "PUT /v2/server/update") {
        record.body = `<${raw.length} bytes>`;
        return this.updatePut(url, raw, record, answer, fail);
      }
      const handler = (this.handlers as Record<string, Handler<EndpointKey> | undefined>)[key];
      if (!handler) return fail("not_found", `the fake agent does not implement ${key}`);

      if (spec.stream) {
        await this.stream(key, req, res, url, params, record);
        return;
      }
      const replayKey = spec.auth === "signed" ? String(req.headers[conventions.idempotencyKeyHeader.toLowerCase()] ?? "") : "";
      const replay = replayKey ? this.idempotent.get(`${record.method} ${url.pathname} ${replayKey}`) : undefined;
      if (replay) return answer(replay.status, replay.body, { [conventions.idempotentReplayHeader]: "true" });

      let parsed: unknown;
      if (body !== "" && !("rawRequest" in spec)) {
        try {
          parsed = JSON.parse(body);
        } catch {
          return fail("invalid", "the body is not JSON");
        }
      }
      const result = await handler({ params, query: url.searchParams, body: parsed as never, actor } as never);
      const payload = result === undefined ? "" : `${JSON.stringify(result)}\n`;
      const status = result === undefined ? 204 : 200;
      if (record.method === "GET" && status === 200) {
        const etag = `"${hashOf(payload)}"`;
        if ((req.headers["if-none-match"] ?? "").split(",").some((t) => t.trim() === etag)) return answer(304, "", { ETag: etag });
        return answer(200, payload, { ETag: etag });
      }
      if (replayKey) this.idempotent.set(`${record.method} ${url.pathname} ${replayKey}`, { status, body: payload });
      answer(status, payload);
    } catch (err) {
      if (err instanceof Fail) return fail(err.code, err.message, err.extra);
      fail("internal", err instanceof Error ? err.message : "internal error");
    }
  }

  /** The two routes that move an image between agents (agent/internal/api/h_artifacts.go): the archive is the raw body of an import and the raw answer of an export. */
  private artifact(
    key: "POST /v2/artifacts/export" | "PUT /v2/artifacts/import",
    url: URL,
    body: string,
    raw: Buffer,
    record: RecordedRequest,
    res: ServerResponse,
    answer: (status: number, payload: string, headers?: Record<string, string>) => void,
    fail: (code: ErrorCode, message: string, extra?: Pick<ErrorBody, "issues" | "hash">) => void,
  ): void {
    const slot = (p: Ref, version: string): string => `${p.project}/${p.service}@${p.env} ${version}`;
    if (key === "POST /v2/artifacts/export") {
      const p = JSON.parse(body) as ArtifactParams;
      const held = this.state.artifacts.get(slot(p, p.version));
      if (!held) return fail("not_found", "no such version");
      const sha = createHash("sha256").update(held.data).digest("hex");
      const give = (): void => {
        record.status = 200;
        res.writeHead(200, {
          "Content-Type": "application/x-tar",
          "Content-Length": String(held.data.length),
          ...(this.state.exportWithoutChecksum ? {} : { "X-Keelson-Sha256": this.state.exportChecksum ?? sha }),
        });
        res.end(held.data);
      };
      if (this.state.exportDelayMs > 0) setTimeout(give, this.state.exportDelayMs);
      else give();
      return;
    }
    const q = url.searchParams;
    const p: ArtifactParams = { project: q.get("project") ?? "", service: q.get("service") ?? "", env: q.get("env") ?? "production", version: q.get("version") ?? "", kind: (q.get("kind") ?? "image") as ArtifactParams["kind"], ...(q.get("sha256") ? { sha256: q.get("sha256") as string } : {}) };
    if (this.state.importRefusal) return fail("conflict", this.state.importRefusal);
    if (p.sha256 && createHash("sha256").update(raw).digest("hex") !== p.sha256) return fail("invalid", "the archive does not hash to the sha256 given");
    const existed = this.state.artifacts.has(slot(p, p.version));
    this.state.artifacts.set(slot(p, p.version), { data: raw });
    answer(200, `${JSON.stringify({ ...p, bytes: raw.length, existed } satisfies ArtifactResult)}\n`);
  }

  /** PUT /v2/server/update (agent/internal/api): the binary is the raw body; what it is, is in the signed query. */
  private updatePut(
    url: URL,
    raw: Buffer,
    record: RecordedRequest,
    answer: (status: number, payload: string, headers?: Record<string, string>) => void,
    fail: (code: ErrorCode, message: string, extra?: Pick<ErrorBody, "issues" | "hash">) => void,
  ): void {
    const u = this.state.update;
    if (!u.supported) return fail("not_found", "not found");
    const version = url.searchParams.get("version") ?? "";
    const sha256 = url.searchParams.get("sha256") ?? "";
    if (plainVersion(version) === null) return fail("invalid", "the version must be vMAJOR.MINOR.PATCH");
    if (createHash("sha256").update(raw).digest("hex") !== sha256) return fail("invalid", "the binary does not hash to the sha256 given");
    // Only forward: a version that is not a plain release (a dev build) has no order and is replaced.
    const order = comparePlain(this.state.info.version, version);
    if (order === 1 || order === 0) return fail("invalid", `${version} is not newer than the running ${this.state.info.version}`);
    if (!u.available) return fail("conflict", "the host's updater is not installed");
    if (u.status.state === "running") return fail("conflict", "an update is already running");
    u.received.push({ version, sha256, bytes: raw.length, contentType: record.headers["content-type"] });
    this.updatePhase = 0;
    u.status = { state: "running", phase: "verifying", from: this.state.info.version, to: version, started_at: iso(Date.now()) };
    answer(200, `${JSON.stringify({ available: true, ...u.status } satisfies AgentUpdate)}\n`);
  }

  /** POST /v2/server/proxy/enable (agent/internal/api/h_proxy.go): the agent's Caddy starts and the proxy is configured, or nothing is done when it already is. */
  private enableProxy(): ProxyEnableResult {
    const p = this.state.proxySetup;
    if (!p.supported) throw new Fail("not_found", "no such route");
    if (p.refusal) throw new Fail(p.refusal.code, p.refusal.message, { reason: p.refusal.reason });
    const already = p.status.configured && p.status.answering;
    const container = { name: "keelson-proxy", image: "caddy:2-alpine", state: "running" };
    if (!already) p.status = { configured: true, admin: p.status.admin, answering: true, managed: true, container };
    const result: ProxyEnableResult = already
      ? { outcome: "already_enabled", managed: p.status.managed, ...(p.status.managed ? { container: container.name, image: container.image } : {}), config_written: false, in_sync: true, message: "The proxy was already enabled: nothing changed." }
      : { outcome: "enabled", managed: true, container: container.name, image: container.image, config_written: true, in_sync: true, message: "Caddy runs in the container keelson-proxy and the proxy is ready." };
    p.enabled.push(result);
    return result;
  }

  /** GET /v2/server/update: each look at a running update moves it one phase on. */
  private updateStatus(): AgentUpdate {
    const u = this.state.update;
    if (!u.supported) throw new Fail("not_found", "not found");
    if (u.status.state === "running" && u.outcome !== "stall") {
      const phases = ["verifying", "installing", "starting"] as const;
      if (this.updatePhase < phases.length) u.status = { ...u.status, phase: phases[this.updatePhase++] };
      else {
        const from = u.status.from ?? "";
        const to = u.status.to ?? "";
        const finished_at = iso(Date.now());
        if (u.outcome === "succeed") {
          u.status = { ...u.status, state: "done", phase: "done", message: `Updated to ${to}.`, finished_at };
          this.state.info = { ...this.state.info, version: to };
        } else if (u.outcome === "roll_back") u.status = { ...u.status, state: "rolled_back", phase: "rolling-back", message: `${to} did not answer its health check; ${from} runs again.`, finished_at };
        else u.status = { ...u.status, state: "failed", phase: "installing", message: "The installer stopped before changing anything. Read update/update.log on the server.", finished_at };
      }
    }
    return { available: u.available, ...u.status };
  }

  private verifySigned(req: IncomingMessage, record: RecordedRequest, body: string): string | undefined {
    const ts = Number(req.headers["x-keelson-timestamp"]);
    const signature = req.headers["x-keelson-signature"];
    const nonce = req.headers["x-keelson-nonce"];
    if (!Number.isFinite(ts) || typeof signature !== "string") return "the request is not signed";
    if (typeof nonce !== "string" || nonce.length < 8 || nonce.length > 64) return "the request has no usable nonce";
    if (Math.abs(Date.now() / 1000 - ts) > 300) return "the signature is out of date";
    if (sign(this.deploySecret, ts, nonce, record.method, record.uri, body) !== signature) return "the signature does not match";
    return undefined;
  }

  private match(method: string, pathname: string): { key: EndpointKey; params: PathParams } | undefined {
    for (const key of Object.keys(endpoints) as EndpointKey[]) {
      const spec = endpoints[key];
      if (spec.method !== method) continue;
      const names: string[] = [];
      const pattern = spec.path.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{(\w+)\}/g, (_, n: string) => (names.push(n), "([^/]+)"));
      const m = new RegExp(`^${pattern}$`).exec(pathname);
      if (m) return { key, params: Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1])])) };
    }
    return undefined;
  }

  private async stream(key: EndpointKey, req: IncomingMessage, res: ServerResponse, url: URL, params: PathParams, record: RecordedRequest): Promise<void> {
    // A service that does not exist is refused before the stream opens, as the agent does.
    if (key === "GET /v2/services/{ref}/logs" || key === "GET /v2/services/{ref}/stats/stream") this.serviceOf(params.ref);
    record.status = 200;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    res.write(": ready\n\n");
    if (key === "GET /v2/events") {
      const last = req.headers[conventions.lastEventIdHeader.toLowerCase()] ?? url.searchParams.get("after");
      const resuming = last !== undefined && last !== null && last !== "";
      const after = resuming ? Number(last) : this.seq;
      const subscriber = { res, filter: url.searchParams };
      if (this.resyncNext || (resuming && after > this.seq)) {
        this.resyncNext = false;
        this.frame(res, this.seq, "resync", { seq: this.seq, time: iso(Date.now()), type: "resync", project: "", service: "", env: "" } satisfies ServerEvent);
      } else {
        for (const e of this.log) if (e.seq > after && wanted(url.searchParams, e)) this.frame(res, e.seq, e.type, e);
      }
      this.streams.add(subscriber);
      req.on("close", () => this.streams.delete(subscriber));
      return;
    }
    if (key === "GET /v2/deployments/{id}/events") {
      for (const e of this.state.deploymentEvents.get(params.id) ?? []) if (e.seq > Number(url.searchParams.get("after") ?? 0)) this.frame(res, e.seq, "event", e);
      res.write("event: end\ndata: {}\n\n");
      res.end();
      return;
    }
    // A service's log: the lines the test put in state.logs, then the end.
    if (key === "GET /v2/services/{ref}/logs") for (const l of this.state.logs.filter((x) => !url.searchParams.get("replica") || x.replica === url.searchParams.get("replica"))) res.write(`event: log\ndata: ${JSON.stringify(l)}\n\n`);
    // Any other stream (stats): the end.
    res.write(`event: end\ndata: {}\n\n`);
    res.end();
  }

  // --- The state's own rules -----------------------------------------------------------------------------------------

  private seedDeployments(): void {
    const make = (id: string, over: Partial<DeploymentSummary>, stepStatus: "done" | "pending" = "done"): Deployment => ({
      id,
      project: "shop",
      service: "web",
      env: "production",
      kind: "container",
      version: "v2",
      status: "succeeded",
      trigger: "manual",
      actor: "dashboard",
      created_at: ago(30 * MIN),
      started_at: ago(30 * MIN),
      finished_at: ago(29 * MIN),
      steps: steps(stepStatus),
      ...over,
    });
    this.state.deployments.push(
      make("d-1", { previous_version: "v1", serving_version: "v2" }),
      make("d-2", { service: "worker", version: "v2", status: "failed", error: "the health check failed", created_at: ago(5 * 24 * HOUR), finished_at: ago(5 * 24 * HOUR - MIN), started_at: ago(5 * 24 * HOUR) }),
    );
    this.state.deploymentEvents.set("d-1", [
      { seq: 1, time: ago(30 * MIN), level: "info", message: "fetching the source", step: "source" },
      { seq: 2, time: ago(29 * MIN), level: "info", message: "image built", step: "build" },
      { seq: 3, time: ago(29 * MIN), level: "info", message: "serving v2", step: "live" },
    ]);
    const web = this.state.projects[0].services[0];
    web.last_deployment = this.state.deployments[0];
    web.previous_version = "v1";
    this.state.projects[0].services[1].last_deployment = this.state.deployments[1];
  }

  private views(): ServiceView[] {
    return this.state.projects.flatMap((p) => p.services);
  }

  private serviceOf(ref: string): ServiceView {
    const m = /^(.+?)\/(.+)@(.+)$/.exec(ref);
    if (!m) throw new Fail("invalid", "a reference is project/service@env");
    const found = this.views().find((s) => sameRef(s, { project: m[1], service: m[2], env: m[3] }));
    if (!found) throw new Fail("not_found", "not found");
    return found;
  }

  /** The service of a reference, which has to be a database. */
  private databaseOf(ref: string): ServiceView {
    const svc = this.serviceOf(ref);
    if (svc.kind !== "database" || !svc.database) throw new Fail("conflict", "this service is not a database");
    return svc;
  }

  /** A run of a job or a database that succeeded at once; a service that is already running one is busy. */
  private startRun(svc: ServiceView, trigger: JobRun["trigger"]): JobRun {
    if (this.state.runs.some((r) => sameRef(r, svc) && r.status === "running")) throw new Fail("busy", "a run is already going");
    const now = iso(Date.now());
    const run: JobRun = { ...refOf(svc), id: `run-${this.state.runs.length + 1}`, trigger, status: "succeeded", started_at: now, finished_at: now };
    this.state.runs = [run, ...this.state.runs];
    return run;
  }

  /** A key that is not an age secret key is refused as the agent refuses it, without echoing it. */
  private checkKey(identity: string): void {
    if (!identity.startsWith("AGE-SECRET-KEY-1")) throw new Fail("invalid", "the identity is not an age secret key");
  }

  private deploymentOf(id: string): Deployment {
    const found = this.state.deployments.find((d) => d.id === id);
    if (!found) throw new Fail("not_found", "not found");
    return found;
  }

  /** Starts a deployment of a version: pending behind a gate, else running, and done at once unless told not to finish. */
  private deploy(svc: ServiceView, version: string, trigger: string, actor: string): Deployment {
    const gated = svc.gate === "manual" && trigger !== "rollback";
    const d: Deployment = {
      id: `d-${randomUUID().slice(0, 8)}`,
      project: svc.project,
      service: svc.service,
      env: svc.env,
      kind: svc.kind,
      version,
      ...(svc.version ? { previous_version: svc.version } : {}),
      status: gated ? "pending" : "running",
      ...(gated ? { waiting_for: "approval" as const, approval: { deployment_id: "", requested_at: iso(Date.now()), needed: svc.approvals ?? 1, approvals: [], self_approval: !svc.no_self_approval } } : { started_at: iso(Date.now()) }),
      trigger,
      actor,
      created_at: iso(Date.now()),
      steps: steps("pending"),
    };
    if (d.approval) d.approval.deployment_id = d.id;
    this.state.deployments.unshift(d);
    this.state.deploymentEvents.set(d.id, [{ seq: 1, time: iso(Date.now()), level: "info", message: gated ? "waiting for approval" : "started" }]);
    svc.last_deployment = d;
    this.emit("deployment.created", d, summary(d), d.id);
    if (!gated && this.autoFinishDeployments) this.finish(d, "succeeded");
    return d;
  }

  private finish(d: Deployment, status: Deployment["status"], error?: string): void {
    d.status = status;
    delete d.waiting_for;
    d.finished_at = iso(Date.now());
    d.started_at ??= d.finished_at;
    if (error) d.error = error;
    d.steps = steps(status === "succeeded" ? "done" : "pending");
    const svc = this.find(d.project, d.service, d.env);
    if (status === "succeeded" && svc.build_only) {
      this.state.artifacts.set(`${d.project}/${d.service}@${d.env} ${d.version}`, { data: Buffer.from(`image of ${d.version}`) });
    } else if (status === "succeeded") {
      svc.previous_version = svc.version;
      svc.version = d.version;
      d.serving_version = d.version;
      svc.state = "live";
    }
    svc.last_deployment = d;
    this.emit("deployment.finished", d, summary(d), d.id);
    if (status === "succeeded") this.emit("service.state", d, { state: svc.state, previous: "live", version: svc.version }, d.id);
  }

  private config(scope: "server" | string): ConfigDocument {
    const file = scope === "server" ? this.state.configs.server : this.state.configs.projects[scope];
    if (!file) throw new Fail("not_found", "not found");
    const hash = hashOf(file.content);
    return { ...(scope === "server" ? {} : { project: scope }), content: file.content, hash, applied_hash: hash, modified_at: iso(NOW), issues: [] };
  }

  private write(scope: "server" | string, content: string, baseHash: string | undefined, force: boolean | undefined): ConfigOutcome {
    const file = scope === "server" ? this.state.configs.server : (this.state.configs.projects[scope] ??= { content: "", version: 0 });
    if (baseHash !== undefined && baseHash !== hashOf(file.content)) throw new Fail("changed", "the file was changed since it was read", { hash: hashOf(file.content) });
    const issues = problems(content);
    if (issues.length > 0 && !force) throw new Fail("invalid", "the document is refused", { issues });
    const unchanged = content === file.content;
    if (!unchanged) {
      file.content = content;
      file.version++;
      (this.configHistory[scope] ??= []).push({ id: file.version, ...(scope === "server" ? {} : { scope }), at: iso(Date.now()), hash: hashOf(content), source: "api", content });
      this.emit("config.changed", scope === "server" ? {} : { project: scope }, { ...(scope === "server" ? {} : { project: scope }), hash: hashOf(content), source: "api" });
      // A file for a project the agent did not know is a new project: it is in force at once, its services not yet deployed.
      if (scope !== "server" && !this.state.projects.some((p) => p.name === scope)) {
        const block = /^services:\n((?:[ \t].*\n?|\n)*)/m.exec(content)?.[1] ?? "";
        const names = [...block.matchAll(/^ {2}([a-z0-9][a-z0-9_-]*):/gm)].map((m) => m[1]);
        this.state.projects.push(
          project({
            name: scope,
            environments: [environment({ name: "production", services: names, state: "unknown" })],
            services: names.map((n) => service({ project: scope, service: n, state: "unknown", version: "", last_deployment: undefined })),
            hash: hashOf(content),
            applied_hash: hashOf(content),
          }),
        );
      }
    }
    return { hash: hashOf(content), content, version: file.version, unchanged, issues: [] };
  }

  /**
   * What the proxy served, made up: each service with hosts serves a daily wave of requests, with a
   * few errors (more on the first service, so a page shows a rate above the threshold), over the range asked, up to now.
   */
  private traffic(query: URLSearchParams): Traffic {
    const range = (query.get("range") ?? "24h") as TrafficRange;
    const [span, step] = ({ "1h": [3600, 60], "24h": [86400, 300], "7d": [604800, 3600], "30d": [2592000, 14400] } as const)[range];
    const service = query.get("service");
    const served = this.state.projects.flatMap((p) => p.services).filter((sv) => sv.hosts.length > 0 && (!service || `${sv.project}/${sv.service}@${sv.env}` === service));
    const totals = (points: TrafficPoint[]) => {
      const sum = (k: "requests" | "status_2xx" | "status_3xx" | "status_4xx" | "status_5xx" | "bytes") => points.reduce((n, x) => n + x[k], 0);
      const requests = sum("requests");
      const pct = (k: "p50_ms" | "p95_ms" | "p99_ms") => (requests ? Math.round(points.reduce((n, x) => n + x[k] * x.requests, 0) / requests) : 0);
      return { requests, status_2xx: sum("status_2xx"), status_3xx: sum("status_3xx"), status_4xx: sum("status_4xx"), status_5xx: sum("status_5xx"), bytes: sum("bytes"), error_percent: requests ? Math.round((sum("status_5xx") / requests) * 10000) / 100 : 0, p50_ms: pct("p50_ms"), p95_ms: pct("p95_ms"), p99_ms: pct("p99_ms") };
    };
    // The current time, not the fixtures' NOW: the pages draw the range up to now.
    const clock = Date.now();
    const now = clock - (clock % (step * 1000));
    const hosts = served.flatMap((sv, si) =>
      sv.hosts.map((host, hi) => {
        const points: TrafficPoint[] = Array.from({ length: span / step }, (_, i) => {
          const at = now - (span / step - 1 - i) * step * 1000;
          const hour = new Date(at).getUTCHours();
          const requests = Math.round(((40 + 30 * Math.sin(((hour - 9) / 24) * 2 * Math.PI)) * step) / 60 / (hi + 1) / (si + 1));
          const errors = Math.round(requests * (si === 0 && i > (span / step) * 0.8 ? 0.07 : 0.004));
          const redirects = Math.round(requests * 0.05);
          return { time: new Date(at).toISOString(), requests, status_2xx: requests - errors - redirects - 1, status_3xx: redirects, status_4xx: 1, status_5xx: errors, bytes: requests * 18_000, error_percent: requests ? Math.round((errors / requests) * 10000) / 100 : 0, p50_ms: 35 + (i % 7) * 3, p95_ms: 180 + (i % 11) * 20, p99_ms: 420 + (i % 5) * 60 };
        });
        return { host, service: { project: sv.project, service: sv.service, env: sv.env }, totals: totals(points), points };
      }),
    );
    const points = hosts[0]?.points.map((p, i) => ({ ...totals(hosts.map((h) => h.points[i])), time: p.time })) ?? [];
    const errors = served.length === 0 ? [] : [{ host: hosts[0].host, service: hosts[0].service, time: iso(clock - 4 * MIN), method: "POST", path: "/api/checkout", status: 502, duration_ms: 30012 }, { host: hosts[0].host, service: hosts[0].service, time: iso(clock - HOUR), method: "GET", path: "/catalogue", status: 500, duration_ms: 812 }];
    return {
      source: { access_log: "/var/log/caddy/access.log", reading: true, last_line: iso(clock - 10_000) },
      range,
      step_seconds: step,
      alert_percent: 5,
      totals: totals(points),
      points,
      hosts: hosts.sort((a, b) => b.totals.requests - a.totals.requests),
      errors,
    };
  }

  /**
   * A small shop the database explorer reads: customers (with a password hash, hidden until revealed), orders (a long note,
   * a binary receipt), products, and a view. Rows are ordered by id; a filter is an equality or a case-blind "contains".
   */
  private explorer(): { overview: DatabaseOverview; rows: (q: { table: string; limit?: number; offset?: number; reveal?: boolean; filter?: { column: string; op: string; value: string } }) => ExploreRows } {
    const col = (name: string, type: string, over: Partial<ExploreColumn> = {}): ExploreColumn => ({ name, type, nullable: true, primary_key: false, sensitive: false, binary: false, ...over });
    const cities = ["Lyon", "Paris", "Nantes", "Lille", "Bordeaux"];
    const tables: Record<string, { columns: ExploreColumn[]; rows: (string | null | { bytes: number })[][] }> = {
      customers: {
        columns: [col("id", "integer", { primary_key: true, nullable: false }), col("email", "text", { nullable: false }), col("name", "text"), col("city", "text"), col("password_hash", "text", { sensitive: true }), col("created_at", "timestamp with time zone", { nullable: false })],
        rows: Array.from({ length: 137 }, (_, i) => [String(i + 1), `client${i + 1}@example.fr`, `Client ${i + 1}`, i % 9 === 0 ? null : cities[i % cities.length], `$argon2id$v=19$m=65536$${(i * 7919).toString(36)}`, `2026-0${1 + (i % 9)}-1${i % 10} 10:${String(i % 60).padStart(2, "0")}:00+00`]),
      },
      orders: {
        columns: [col("id", "bigint", { primary_key: true, nullable: false }), col("customer_id", "integer"), col("total", "numeric(10,2)"), col("status", "text"), col("note", "text"), col("receipt", "bytea", { binary: true })],
        rows: Array.from({ length: 412 }, (_, i) => [String(i + 1), String(1 + (i % 137)), (19.9 + (i % 13) * 7.5).toFixed(2), ["paid", "shipped", "delivered", "refunded"][i % 4], i % 5 === 0 ? "Gift wrap, please. ".repeat(140) : null, { bytes: 18_000 + i }]),
      },
      products: {
        columns: [col("id", "integer", { primary_key: true, nullable: false }), col("name", "text"), col("price", "numeric(10,2)"), col("stock", "integer")],
        rows: Array.from({ length: 24 }, (_, i) => [String(i + 1), `Item n°${i + 1}`, (24.9 + i).toFixed(2), String((i * 37) % 90)]),
      },
    };
    const overview: DatabaseOverview = {
      engine: "postgres",
      server_version: "16.4",
      database: "shop",
      size_bytes: 71_303_168,
      connections: 7,
      max_connections: 100,
      started_at: ago(39 * 24 * HOUR),
      long_queries: 0,
      tables: [
        { schema: "public", name: "orders", kind: "table", rows: 412, row_count: "estimated", size_bytes: 9_437_184, indexes: 2 },
        { schema: "public", name: "customers", kind: "table", rows: 137, row_count: "estimated", size_bytes: 196_608, indexes: 2 },
        { schema: "public", name: "products", kind: "table", rows: 24, row_count: "estimated", size_bytes: 65_536, indexes: 1 },
        { schema: "public", name: "big_orders", kind: "view", rows: 0, row_count: "unknown", indexes: 0 },
      ],
      tables_capped: false,
    };
    const rows = (q: { table: string; limit?: number; offset?: number; reveal?: boolean; filter?: { column: string; op: string; value: string } }): ExploreRows => {
      const t = tables[q.table];
      if (!t) throw new Fail("not_found", "no such table");
      const limit = q.limit ?? 50;
      const offset = q.offset ?? 0;
      const f = q.filter;
      const at = f ? t.columns.findIndex((c) => c.name === f.column) : -1;
      const kept = t.rows.filter((r) => {
        if (!f) return true;
        const v = r[at];
        if (typeof v !== "string") return false;
        return f.op === "equals" ? v === f.value : v.toLowerCase().includes(f.value.toLowerCase());
      });
      const cell = (c: ExploreColumn, v: string | null | { bytes: number }): ExploreCell => {
        if (v === null) return { null: true };
        if (c.sensitive && !q.reveal) return { hidden: true };
        if (typeof v !== "string") return { size_bytes: v.bytes };
        return v.length > 2048 ? { value: v.slice(0, 2048), truncated: true, size_bytes: v.length } : { value: v };
      };
      return {
        schema: "public",
        table: q.table,
        kind: "table",
        columns: t.columns,
        indexes: [{ name: `${q.table}_pkey`, columns: ["id"], unique: true, primary: true }],
        order_by: ["id"],
        rows: kept.slice(offset, offset + limit).map((r) => r.map((v, i) => cell(t.columns[i], v))),
        offset,
        limit,
        more: offset + limit < kept.length,
        revealed: q.reveal ?? false,
      };
    };
    return { overview, rows };
  }

  private page<T>(items: T[], query: URLSearchParams): Page<T> {
    const limit = Math.min(Number(query.get("limit") ?? conventions.defaultPageSize) || conventions.defaultPageSize, conventions.maxPageSize);
    const offset = query.get("cursor") ? Number(Buffer.from(query.get("cursor") as string, "base64url").toString()) : 0;
    if (!Number.isFinite(offset)) throw new Fail("invalid", "bad cursor");
    const next = offset + limit < items.length ? Buffer.from(String(offset + limit)).toString("base64url") : undefined;
    return { items: items.slice(offset, offset + limit), ...(next ? { next } : {}) };
  }

  private readonly handlers: Handlers = {
    "GET /v2/health": () => ({ ok: true }),
    "GET /v2/info": () => this.state.info,
    "GET /v2/system": () => this.state.system,
    "GET /v2/system/health": () => this.state.health,
    "GET /v2/capabilities": () => this.state.capabilities,
    "GET /v2/server/update": () => this.updateStatus(),
    "GET /v2/server/restart": () => {
      if (!this.state.restart.supported) throw new Fail("not_found", "no such route");
      return this.state.restart.view;
    },
    "PUT /v2/server/restart": ({ body }) => {
      const r = this.state.restart;
      if (!r.view.available) throw new Fail("conflict", "the host's side is not installed");
      return (r.view = { available: true, state: "scheduled", at: body.at ?? iso(Date.now()), ...(body.skip_backups ? { skip_backups: true } : {}) });
    },
    "DELETE /v2/server/restart": () => {
      const r = this.state.restart;
      if (r.view.state !== "scheduled") throw new Fail("conflict", "no restart is planned");
      return (r.view = { ...r.view, state: "cancelled" });
    },
    "GET /v2/server/proxy/status": () => {
      if (!this.state.proxySetup.supported) throw new Fail("not_found", "no such route");
      return this.state.proxySetup.status;
    },
    "POST /v2/server/proxy/enable": () => this.enableProxy(),
    "POST /v2/server/postgres/update": () => ({ ...POSTGRES, update: { from: "16.4", phase: "downloading", started_at: iso(Date.now()) } }),
    "POST /v2/server/mysql/update": () => ({
      exists: true, state: "running", running: true, container: "keelson-mysql", image: "mysql:8.4", server_version: "8.4.11", size_bytes: 0, volume: "keelson-mysql-data",
      network: "keelson", host: "keelson-mysql", port: 3316, memory_bytes: 536870912, settings_current: true, databases: [],
      update: { from: "8.4.11", phase: "downloading", started_at: iso(Date.now()) },
    }),
    "POST /v2/server/postgres/upgrade": ({ body }) => {
      if (body.version <= 16) throw new Fail("conflict", "PostgreSQL 16 runs: choose a later version");
      return {
        ...POSTGRES,
        upgrade: { from: 16, to: body.version, try_only: body.try_only, phase: "trying", started_at: iso(Date.now()) },
      };
    },
    "GET /v2/events": () => ({}) as ServerEvent,

    "GET /v2/projects": ({ query }) =>
      this.page(
        this.state.projects.map((p) => ({ name: p.name, enabled: p.enabled, hash: p.hash, applied_hash: p.applied_hash, modified_at: p.modified_at, environments: p.environments.map((e) => e.name), services: p.services.length, state: p.environments[0]?.state ?? "unknown", stale: p.services.filter((s) => s.stale.length > 0).length })),
        query,
      ),
    "GET /v2/projects/{project}": ({ params }) => {
      const p = this.state.projects.find((x) => x.name === params.project);
      if (!p) throw new Fail("not_found", "not found");
      return p;
    },
    "GET /v2/projects/{project}/services": ({ params, query }) => this.page(this.views().filter((s) => s.project === params.project && (!query.get("env") || s.env === query.get("env")) && (!query.get("kind") || s.kind === query.get("kind"))), query),
    "GET /v2/projects/{project}/environments": ({ params, query }) => this.page(this.state.projects.find((p) => p.name === params.project)?.environments ?? [], query),
    "GET /v2/projects/{project}/config": ({ params }) => this.config(params.project),
    "PUT /v2/projects/{project}/config": ({ params, body }) => this.write(params.project, body.content, body.base_hash, body.force),
    "PATCH /v2/projects/{project}/config": ({ params, body }) => {
      const current = this.config(params.project);
      if (body.base_hash !== current.hash) throw new Fail("changed", "the file was changed since it was read", { hash: current.hash });
      return this.write(params.project, `${current.content}# ${JSON.stringify(body.ops)}\n`, body.base_hash, body.force);
    },
    "POST /v2/projects/{project}/config/validate": ({ params, body }) => {
      const content = body.content ?? this.config(params.project).content;
      const issues = problems(content);
      return { ok: issues.length === 0, issues, hash: hashOf(content) };
    },
    "GET /v2/projects/{project}/config/versions": ({ params, query }) => this.page([...(this.configHistory[params.project] ?? [])].reverse().map((v) => ({ ...v, content: undefined })), query),
    "GET /v2/projects/{project}/config/versions/{id}": ({ params }) => {
      const v = (this.configHistory[params.project] ?? []).find((x) => String(x.id) === params.id);
      if (!v) throw new Fail("not_found", "not found");
      return v;
    },
    "POST /v2/projects/{project}/config/versions/{id}/restore": ({ params, body }) => {
      const v = (this.configHistory[params.project] ?? []).find((x) => String(x.id) === params.id);
      if (!v?.content) throw new Fail("not_found", "not found");
      return this.write(params.project, v.content, body.base_hash, body.force);
    },
    "DELETE /v2/projects/{project}": ({ params, query }) => {
      const p = this.state.projects.find((x) => x.name === params.project);
      if (!p) throw new Fail("not_found", "not found");
      const policy = query.get("volumes");
      if (policy !== "keep" && policy !== "delete") throw new Fail("invalid", "say what to do with the volumes: keep or delete");
      this.state.projects = this.state.projects.filter((x) => x !== p);
      return { stopped: p.services.map((s) => ({ project: s.project, service: s.service, env: s.env })), volumes: p.volumes, volume_policy: policy };
    },
    "PUT /v2/projects/{project}/environments/{pr}": ({ params, body }) => {
      const name = previewOf(params.pr);
      const p = this.state.projects.find((x) => x.name === params.project);
      if (!p) throw new Fail("not_found", "not found");
      const template = p.environments.find((e) => e.kind === "template" && (!body.template || e.name === body.template));
      if (!template) throw new Fail("not_found", "this project has no such template");
      const asked = Object.keys(body.services);
      const extra = asked.find((s) => !template.services.includes(s));
      if (extra) throw new Fail("invalid", `the environment has no service ${extra}`);
      const missing = template.services.find((s) => !asked.includes(s));
      if (missing) throw new Fail("invalid", `every service of the environment is deployed together: ${missing} is missing from services`);
      const created = !p.environments.some((e) => e.name === name);
      const instance: Environment = { name, kind: "instance", enabled: true, template: template.name, key: params.pr, services: Object.keys(body.services), hosts: [], state: "live", created_at: iso(Date.now()), expires_at: iso(Date.now() + 24 * HOUR) };
      p.environments = [...p.environments.filter((e) => e.name !== name), instance];
      this.emit("environment.updated", { project: p.name }, instance);
      return { ...instance, created, deployments: [] } satisfies EnvironmentResult;
    },
    "DELETE /v2/projects/{project}/environments/{pr}": ({ params }) => {
      const name = previewOf(params.pr);
      const p = this.state.projects.find((x) => x.name === params.project);
      const e = p?.environments.find((x) => x.name === name && x.kind === "instance");
      if (!p || !e) throw new Fail("not_found", "not found");
      p.environments = p.environments.filter((x) => x !== e);
      this.emit("environment.removed", { project: p.name }, { project: p.name, name: e.name });
      return undefined;
    },
    "GET /v2/server/config": () => this.config("server"),
    "PUT /v2/server/config": ({ body }) => this.write("server", body.content, body.base_hash, body.force),
    "PATCH /v2/server/config": ({ body }) => {
      const current = this.config("server");
      if (body.base_hash !== current.hash) throw new Fail("changed", "the file was changed since it was read", { hash: current.hash });
      return this.write("server", `${current.content}# ${JSON.stringify(body.ops)}\n`, body.base_hash, body.force);
    },
    "POST /v2/server/config/validate": ({ body }) => {
      const content = body.content ?? this.config("server").content;
      const issues = problems(content);
      return { ok: issues.length === 0, issues, hash: hashOf(content) };
    },
    "GET /v2/server/config/versions": ({ query }) => this.page([...(this.configHistory.server ?? [])].reverse().map((v) => ({ ...v, content: undefined })), query),
    "GET /v2/server/config/versions/{id}": ({ params }) => {
      const v = (this.configHistory.server ?? []).find((x) => String(x.id) === params.id);
      if (!v) throw new Fail("not_found", "not found");
      return v;
    },
    "POST /v2/server/config/versions/{id}/restore": ({ params, body }) => {
      const v = (this.configHistory.server ?? []).find((x) => String(x.id) === params.id);
      if (!v?.content) throw new Fail("not_found", "not found");
      return this.write("server", v.content, body.base_hash, body.force);
    },

    "GET /v2/notifications/history": ({ query }) => this.page(this.state.notificationHistory, query),
    "POST /v2/notifications/test": () => ({ channels: this.state.notificationTest }),

    "GET /v2/services/{ref}": ({ params }) => this.serviceOf(params.ref),
    "POST /v2/services/{ref}/actions": ({ params, body }) => {
      const svc = this.serviceOf(params.ref);
      const previous = svc.state;
      svc.state = body.action === "stop" ? "stopped" : "live";
      this.emit("service.state", svc, { state: svc.state, previous, version: svc.version });
      return svc;
    },

    "GET /v2/deployments": ({ query }) => {
      const wantStatus = query.get("status");
      const wantProject = query.get("project");
      const wantService = query.get("service");
      const wantEnv = query.get("env");
      const wantWaiting = query.get("waiting_for");
      return this.page(
        this.state.deployments.filter((d) => (!wantStatus || d.status === wantStatus) && (!wantProject || d.project === wantProject) && (!wantService || d.service === wantService) && (!wantEnv || d.env === wantEnv) && (!wantWaiting || d.waiting_for === wantWaiting)).map(summary),
        query,
      );
    },
    "GET /v2/deployments/{id}": ({ params }) => this.deploymentOf(params.id),
    "GET /v2/deployments/{id}/events": () => ({}) as Event,
    "GET /v2/services/{ref}/logs": () => ({}) as LogLine,
    "POST /v2/services/{ref}/deployments": ({ params, body, actor }) => {
      const svc = this.serviceOf(params.ref);
      // A build-only service builds the commit into an image and stops there; its version is the image's reference. Nothing
      // named deploys what the file names (here: what the service runs).
      const version = svc.build_only && body.sha ? `keelson-local/${svc.service}:${body.sha}` : (body.version ?? body.tag ?? body.digest ?? body.sha ?? svc.version ?? (svc.plan?.image && !svc.plan.build ? "tag-from-file" : svc.kind === "database" ? "20260102T030405Z-local" : undefined));
      if (!version) throw new Fail("invalid", "the file names no version of this service: say one, or a commit to build");
      if (this.state.deployRefusal) throw new Fail(this.state.deployRefusal.code, this.state.deployRefusal.message);
      // What was built elsewhere is deployed from the engine: an image that was never imported is not there to start.
      if (svc.build_on && body.version?.startsWith("keelson-local/") && !this.state.artifacts.has(`${svc.project}/${svc.service}@${svc.env} ${body.version}`)) throw new Fail("not_found", `the image ${body.version} is not on this server`);
      if (this.state.deployments.some((d) => d.status === "running" && sameRef(d, svc))) throw new Fail("busy", "another deployment of this service is running");
      return this.deploy(svc, version, body.trigger ?? "api", actor);
    },
    "POST /v2/deployments/{id}/cancel": ({ params }) => {
      const d = this.deploymentOf(params.id);
      if (d.status !== "pending" && d.status !== "running") throw new Fail("conflict", "the deployment is over");
      this.finish(d, "cancelled");
      return d;
    },
    "POST /v2/deployments/{id}/approve": ({ params, body, actor }) => this.decide(params.id, "approved", body?.comment, actor),
    "POST /v2/deployments/{id}/reject": ({ params, body, actor }) => this.decide(params.id, "rejected", body?.comment, actor),
    "POST /v2/deployments/{id}/retry": ({ params, actor }) => {
      const d = this.deploymentOf(params.id);
      if (d.status === "pending" || d.status === "running") throw new Fail("conflict", "the deployment is not over");
      return this.deploy(this.find(d.project, d.service, d.env), d.version, "retry", actor);
    },
    "POST /v2/services/{ref}/rollback": ({ params, actor }) => {
      const svc = this.serviceOf(params.ref);
      if (!svc.previous_version) throw new Fail("conflict", "there is no version to go back to");
      return this.deploy(svc, svc.previous_version, "rollback", actor);
    },
    "POST /v2/services/{ref}/promote": ({ params, body, actor }) => {
      const from = this.serviceOf(params.ref);
      if (!from.version) throw new Fail("conflict", "nothing serves here");
      const to = this.views().find((s) => s.project === from.project && s.service === from.service && s.env === body.to);
      if (!to) throw new Fail("not_found", "not found");
      return this.deploy(to, from.version, "promotion", actor);
    },

    "GET /v2/secrets": ({ query }) => this.page(this.state.secrets[query.get("scope") as "shop"] ?? [], query),
    "PUT /v2/secrets": ({ body }) => {
      const list = (this.state.secrets[body.scope as "shop"] ??= []);
      const changed = Object.keys(body.set ?? {});
      for (const name of changed) {
        const at = iso(Date.now());
        const known = list.find((s) => s.name === name);
        if (known) known.updated_at = at;
        else list.push({ name, scope: body.scope, updated_at: at });
      }
      const removed = (body.unset ?? []).filter((n) => list.some((s) => s.name === n));
      this.state.secrets[body.scope as "shop"] = list.filter((s) => !removed.includes(s.name));
      const stale = this.views().filter((s) => s.project === body.scope && s.kind === "container");
      this.emit("secrets.changed", { project: body.scope }, { scope: body.scope, changed, removed });
      return { changed, removed, stale: stale.map((s) => ({ project: s.project, service: s.service, env: s.env })) };
    },
    "DELETE /v2/secrets": ({ query }) => {
      const scope = query.get("scope") ?? "";
      const removed = (this.state.secrets[scope as "shop"] ?? []).map((s) => s.name);
      delete (this.state.secrets as Record<string, SecretInfo[]>)[scope];
      return { changed: [], removed, stale: [] };
    },

    "GET /v2/connections": ({ query }) => this.page(this.state.connections, query),
    "PUT /v2/connections/{type}/{name}": ({ params, body }) => {
      const known = this.state.connections.find((c) => c.type === params.type && c.name === params.name);
      const secrets = Object.keys(body.secrets);
      const view: ConnectionView = { name: params.name, type: params.type, defined: known?.defined ?? true, fields: known?.fields ?? {}, secrets_set: [...new Set([...(known?.secrets_set ?? []), ...secrets])], missing: [], updated_at: iso(Date.now()), fingerprint: hashOf(JSON.stringify(body.secrets)), used_by: known?.used_by ?? [] };
      this.state.connections = [...this.state.connections.filter((c) => c !== known), view];
      this.emit("connection.changed", {}, { name: `${params.type}/${params.name}`, deleted: false });
      return view;
    },
    "DELETE /v2/connections/{type}/{name}": ({ params }) => {
      const known = this.state.connections.find((c) => c.type === params.type && c.name === params.name);
      if (!known) throw new Fail("not_found", "not found");
      if (known.used_by.length > 0) throw new Fail("conflict", "a service uses this connection", { issues: known.used_by.map((u) => ({ severity: "error", path: keyOf(u), message: "uses it" })) });
      this.state.connections = this.state.connections.filter((c) => c !== known);
      this.emit("connection.changed", {}, { name: `${params.type}/${params.name}`, deleted: true });
      return undefined;
    },
    "GET /v2/connections/{type}/{name}/fingerprint": ({ params }) => {
      const known = this.state.connections.find((c) => c.type === params.type && c.name === params.name);
      if (!known) throw new Fail("not_found", "not found");
      return { name: `${params.type}/${params.name}`, fingerprint: known.fingerprint ?? "", updated_at: known.updated_at ?? iso(NOW) };
    },
    "POST /v2/connections/{type}/{name}/test": () => this.state.connectionTest,

    "GET /v2/traffic": ({ query }) => this.traffic(query),
    "GET /v2/server/proxy": () => ({
      type: "caddy",
      admin: "http://127.0.0.1:2019",
      in_sync: true,
      generated: "",
      routes: this.views().filter((s) => s.hosts.length > 0).map((s) => ({ kind: "service" as const, hosts: s.hosts, service: { project: s.project, service: s.service, env: s.env }, target: "127.0.0.1:8080", running: s.state === "live" })),
      unrouted: [],
    }),
    "GET /v2/server/observed": ({ query }) => this.page(this.state.observed, query),
    "POST /v2/server/observed/{container}/adopt": ({ params, body }) => {
      const container = this.state.observed.find((o) => o.container === params.container);
      if (!container) throw new Fail("not_found", "not found");
      if (!container.adoptable) throw new Fail("conflict", container.reason ?? "this container cannot be adopted");
      const existing = this.state.configs.projects[body.ref.project];
      const current = existing ? this.config(body.ref.project) : undefined;
      if (current && body.base_hash !== current.hash) throw new Fail("changed", "the file was changed since it was read", { hash: current.hash });
      const written = this.write(body.ref.project, `${current?.content ?? ""}# adopted ${container.container} as ${body.ref.service}\n`, body.base_hash, false);
      this.state.observed = this.state.observed.filter((o) => o !== container);
      return { ...body.ref, env: body.ref.env || "production", hash: written.hash, content: written.content, issues: [] };
    },
    "GET /v2/services/{ref}/runs": ({ params, query }) => {
      const svc = this.serviceOf(params.ref);
      return this.page(this.state.runs.filter((r) => sameRef(r, svc)), query);
    },
    "POST /v2/services/{ref}/runs": ({ params }) => {
      const svc = this.serviceOf(params.ref);
      if (svc.kind !== "job") throw new Fail("conflict", "this service is not a job");
      if (!svc.enabled) throw new Fail("conflict", "the job is switched off");
      return this.startRun(svc, "manual");
    },
    "GET /v2/services/{ref}/backups": ({ params, query }) => this.page(this.state.backups[keyOf(this.databaseOf(params.ref))] ?? [], query),
    "POST /v2/services/{ref}/backups": ({ params }) => {
      const svc = this.databaseOf(params.ref);
      if (!svc.database?.backups) throw new Fail("conflict", "the database has no backup section");
      const run = this.startRun(svc, "manual");
      const key = keyOf(svc);
      this.state.backups[key] = [{ key: `${svc.service}/${svc.service}-${run.id}.dump.age`, name: `${svc.service}-${run.id}.dump.age`, size_bytes: 4_200_000, created_at: run.started_at }, ...(this.state.backups[key] ?? [])];
      return run;
    },
    "GET /v2/services/{ref}/live": ({ params }) => {
      this.databaseOf(params.ref);
      return this.state.live;
    },
    "POST /v2/services/{ref}/restore": ({ params, body }) => {
      const svc = this.databaseOf(params.ref);
      this.checkKey(body.identity);
      if (!(this.state.backups[keyOf(svc)] ?? []).some((b) => b.key === body.backup)) throw new Fail("not_found", "no such backup");
      if (body.overwrite && body.confirm !== svc.database?.database) throw new Fail("invalid", "the confirmation is not the database's name");
      const run = this.startRun(svc, "restore" as JobRun["trigger"]);
      return { run_id: run.id, target: body.overwrite ? (svc.database?.database ?? svc.service) : (body.target ?? `${svc.database?.database ?? svc.service}_restore_20261120`) };
    },
    "POST /v2/services/{ref}/restore-test": ({ params, body }) => {
      const svc = this.databaseOf(params.ref);
      this.checkKey(body.identity);
      const backups = this.state.backups[keyOf(svc)] ?? [];
      const chosen = backups.find((b) => b.key === body.backup) ?? backups[0];
      if (!chosen) throw new Fail("conflict", "there is no backup to test");
      const test: RestoreTest = {
        ...refOf(svc),
        id: `test-${this.state.restoreTests.length + 1}`,
        backup: chosen.key,
        backup_time: chosen.created_at,
        started_at: iso(Date.now()),
        finished_at: iso(Date.now()),
        status: "passed",
        tables: [{ name: "orders", backup_rows: 7, live_rows: 9 }],
      };
      this.state.restoreTests = [test, ...this.state.restoreTests];
      return { test_id: test.id, backup: chosen.key };
    },
    "GET /v2/services/{ref}/restore-tests": ({ params, query }) => {
      const svc = this.databaseOf(params.ref);
      return this.page(this.state.restoreTests.filter((t) => sameRef(t, svc)), query);
    },
    "GET /v2/services/{ref}/explore": ({ params }) => {
      this.databaseOf(params.ref);
      return this.explorer().overview;
    },
    "POST /v2/services/{ref}/explore/rows": ({ params, body }) => {
      this.databaseOf(params.ref);
      return this.explorer().rows(body);
    },
    "POST /v2/services/{ref}/verify-key": ({ params, body }) => {
      const svc = this.databaseOf(params.ref);
      const newest = (this.state.backups[keyOf(svc)] ?? [])[0];
      if (!newest) return { ok: false, reason: "no_backup" } satisfies KeyCheck;
      if (this.state.acceptedKey !== undefined && body.identity !== this.state.acceptedKey) return { ok: false, reason: "wrong_key" } satisfies KeyCheck;
      return { ok: true, backup: newest.key, backup_time: newest.created_at } satisfies KeyCheck;
    },
    "POST /v2/services/{ref}/clone": ({ params, body }) => {
      const svc = this.databaseOf(params.ref);
      if (body.confirm !== keyOf(svc)) throw new Fail("invalid", "the confirmation is not the database's reference");
      const from = this.databaseOf(keyOf(body.from));
      if (body.backup) this.checkKey(body.identity ?? "");
      if (from.database?.engine !== svc.database?.engine) throw new Fail("conflict", "the databases have different engines");
      return this.startRun(svc, "manual");
    },
    "POST /v2/services/{ref}/rotate-password": ({ params, body }) => {
      const svc = this.databaseOf(params.ref);
      if (body.confirm !== keyOf(svc)) throw new Fail("invalid", "the confirmation is not the database's reference");
      if (!svc.database?.managed) throw new Fail("conflict", "only a managed database has a password to rotate");
      return { stale: this.views().filter((s) => s.project === svc.project && s.env === svc.env && s.kind === "container").map(refOf) };
    },
    "GET /v2/proofs": ({ query }) => this.page(this.state.proofs, query),
    "GET /v2/audit": ({ query }) => this.page([], query),
  };

  private decide(id: string, decision: "approved" | "rejected", comment: string | undefined, actor: string): Deployment {
    const d = this.deploymentOf(id);
    if (d.status !== "pending" || d.waiting_for !== "approval" || !d.approval) throw new Fail("conflict", "the deployment does not wait for approval");
    if (decision === "approved") {
      if (!d.approval.self_approval && d.actor === actor) throw new Fail("conflict", "you asked for this deployment: somebody else must approve it");
      if (d.approval.approvals.some((v) => v.by === actor)) throw new Fail("conflict", "you have approved this deployment: the other approvals must come from other people");
      d.approval = { ...d.approval, approvals: [...d.approval.approvals, { by: actor, at: iso(Date.now()) }] };
      if (d.approval.approvals.length < d.approval.needed) {
        this.emit("deployment.updated", d, summary(d), d.id);
        return d;
      }
    }
    d.approval = { ...d.approval, decided_at: iso(Date.now()), decided_by: actor, decision: comment ? `${decision}: ${comment}` : decision };
    if (decision === "rejected") this.finish(d, "cancelled", "rejected");
    else {
      d.status = "running";
      delete d.waiting_for;
      d.started_at = iso(Date.now());
      this.emit("deployment.updated", d, summary(d), d.id);
      if (this.autoFinishDeployments) this.finish(d, "succeeded");
    }
    return d;
  }
}

/** A deployment as the lists and events carry it: without its steps, its approval and its details. */
function summary(d: Deployment): DeploymentSummary {
  const out: Partial<Deployment> = { ...d };
  delete out.detail;
  delete out.committed_at;
  delete out.steps;
  delete out.approval;
  return out as DeploymentSummary;
}

/** A document that says INVALID on a line is refused, at that line: enough to show where a problem goes. */
function problems(content: string): Issue[] {
  const line = content.split("\n").findIndex((l) => l.includes("INVALID"));
  return line < 0 ? [] : [{ severity: "error", path: "services.web", line: line + 1, message: "this value is not valid" }];
}

function wanted(filter: URLSearchParams, e: ServerEvent): boolean {
  if (e.project === "") return true;
  const project = filter.get("project");
  const service = filter.get("service");
  const env = filter.get("env");
  return (!project || e.project === project) && (!service || e.service === service) && (!env || e.env === env);
}
