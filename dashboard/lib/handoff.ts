import "server-only";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { ArtifactParams, ArtifactResult, DeployRequest, Deployment, EventLevel, Ref } from "@/contract/types";
import { agentFor, type AgentClient } from "@/lib/agent";
import { AgentError, refKey } from "@/lib/agent-core";
import { audit } from "@/lib/auth/store";
import { db } from "@/lib/db";
import { announceChange, fleetSnapshot } from "@/lib/fleet-cache";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { formatBytes } from "@/lib/format";
import {
  DEPLOY_BUSY_MS,
  FAILURE_SHOWN_MS,
  TRANSFER_TIMEOUT_MS,
  builderRefusal,
  canCancel,
  failureText,
  isChecksum,
  judgeBuild,
  overdue,
  phaseOf,
  progressText,
  toView,
  type BuilderCheck,
  type Handoff,
  type HandoffEvent,
  type HandoffPhase,
  type HandoffRow,
  type HandoffStatus,
  type Refusal,
} from "@/lib/handoff-core";
import type { HandoffHost, HandoffRequest, OpAuditEntry, OpsContext } from "@/lib/ops/context";
import { failure, fromError, ok, type OpResult } from "@/lib/ops/result";
import { sourceFor } from "@/lib/ops/source-for";
import { getCredentials, listServers, type ServerCredentials } from "@/lib/servers";

// The handoff of a build (docs/build-on.md): a commit of a service that builds on another server is built there, the image
// crosses to the server that runs the service, and that server deploys it. Every handoff is a row of `handoffs`, moved from
// state to state by compare-and-set (`UPDATE ... WHERE status = <the state it was read in>`), so a cancel, a second worker or
// a restart can never move one twice, and every state can be run again after a crash: the build is read, not started again;
// the import of an image that is there is a no-op; the serving deployment carries an idempotency key, and is never asked for
// when the row already names it.

/** How often the worker looks at the handoffs in flight. */
export const TICK_MS = 5_000;

/** How many finished handoffs are kept. */
const KEPT = 200;

const SHORT_WAIT_MS = 5_000;

/** How often a transfer going on writes how far it got. */
const PROGRESS_MS = 10_000;

// --- The rows ------------------------------------------------------------------------------------------------------------------

const COLUMNS =
  "id, created_at, updated_at, serving_server_id, serving_server_name, builder_server_id, builder_server_name, project, service, env, sha, branch, committed_at, trigger, actor, request_key, builder_deployment_id, serving_deployment_id, version, status, error";

const text = (v: unknown): string | null => (typeof v === "string" ? v : null);

function toRow(r: Record<string, unknown>): HandoffRow {
  return {
    id: String(r.id),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    servingServerId: String(r.serving_server_id),
    servingServerName: String(r.serving_server_name),
    builderServerId: String(r.builder_server_id),
    builderServerName: String(r.builder_server_name),
    project: String(r.project),
    service: String(r.service),
    env: String(r.env),
    sha: String(r.sha),
    branch: text(r.branch),
    committedAt: text(r.committed_at),
    trigger: String(r.trigger),
    actor: String(r.actor),
    requestKey: text(r.request_key),
    builderDeploymentId: text(r.builder_deployment_id),
    servingDeploymentId: text(r.serving_deployment_id),
    version: text(r.version),
    status: r.status as HandoffStatus,
    error: text(r.error),
  };
}

const WHERE_REF = "serving_server_id = ? AND project = ? AND service = ? AND env = ?";
const IN_FLIGHT_SQL = "status IN ('building', 'transferring', 'deploying')";

export function getHandoff(id: string): HandoffRow | undefined {
  const row = db().prepare(`SELECT ${COLUMNS} FROM handoffs WHERE id = ?`).get(id);
  return row ? toRow(row) : undefined;
}

/** The handoff a deployment belongs to: as the builder's build or as the serving server's deployment of the image. */
export function handoffOfDeployment(deploymentId: string): HandoffRow | undefined {
  const row = db().prepare(`SELECT ${COLUMNS} FROM handoffs WHERE serving_deployment_id = ? OR builder_deployment_id = ? ORDER BY created_at DESC LIMIT 1`).get(deploymentId, deploymentId);
  return row ? toRow(row) : undefined;
}

/** The handoffs that still have work to do, oldest first. */
export function inFlightHandoffs(): HandoffRow[] {
  return db().prepare(`SELECT ${COLUMNS} FROM handoffs WHERE ${IN_FLIGHT_SQL} ORDER BY created_at, id`).all().map(toRow);
}

/** The handoff in flight for a service of a server, if any (there is at most one). */
export function inFlightFor(servingServerId: string, ref: Ref): HandoffRow | undefined {
  const row = db().prepare(`SELECT ${COLUMNS} FROM handoffs WHERE ${WHERE_REF} AND ${IN_FLIGHT_SQL}`).get(servingServerId, ref.project, ref.service, ref.env);
  return row ? toRow(row) : undefined;
}

/** The handoff that waits for the one in flight, if any (there is at most one: the newest commit). */
export function waitingFor(servingServerId: string, ref: Ref): HandoffRow | undefined {
  const row = db().prepare(`SELECT ${COLUMNS} FROM handoffs WHERE ${WHERE_REF} AND status = 'waiting'`).get(servingServerId, ref.project, ref.service, ref.env);
  return row ? toRow(row) : undefined;
}

/** The handoffs whose turn has come: they waited, and nothing of their service is in flight any more. */
function nextHandoffs(): HandoffRow[] {
  return db()
    .prepare(
      `SELECT ${COLUMNS} FROM handoffs AS w WHERE status = 'waiting' AND NOT EXISTS (
         SELECT 1 FROM handoffs AS f WHERE f.serving_server_id = w.serving_server_id AND f.project = w.project AND f.service = w.service AND f.env = w.env AND f.${IN_FLIGHT_SQL}
       ) ORDER BY created_at, id`,
    )
    .all()
    .map(toRow);
}

/** The newest handoff of a service of a server, in whatever state. */
export function latestHandoff(servingServerId: string, ref: Ref): HandoffRow | undefined {
  const row = db().prepare(`SELECT ${COLUMNS} FROM handoffs WHERE ${WHERE_REF} ORDER BY created_at DESC, id DESC LIMIT 1`).get(servingServerId, ref.project, ref.service, ref.env);
  return row ? toRow(row) : undefined;
}

/** The newest handoffs, newest first, optionally of one service; `status` narrows to one state. */
export function listHandoffs(limit: number, filter: { servingServerId?: string; project?: string; service?: string; env?: string; status?: HandoffStatus } = {}): HandoffRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  for (const [column, value] of [
    ["serving_server_id", filter.servingServerId],
    ["project", filter.project],
    ["service", filter.service],
    ["env", filter.env],
    ["status", filter.status],
  ] as const) {
    if (value === undefined) continue;
    where.push(`${column} = ?`);
    args.push(value);
  }
  const sql = `SELECT ${COLUMNS} FROM handoffs ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ?`;
  return db()
    .prepare(sql)
    .all(...args, limit)
    .map(toRow);
}

/** Writes a new handoff; false when the service already has one in flight (the partial unique index decides, not a read before). */
function insertHandoff(row: HandoffRow): boolean {
  try {
    db()
      .prepare(`INSERT INTO handoffs (${COLUMNS}) VALUES (${COLUMNS.split(",").map(() => "?").join(", ")})`)
      .run(
        row.id,
        row.createdAt,
        row.updatedAt,
        row.servingServerId,
        row.servingServerName,
        row.builderServerId,
        row.builderServerName,
        row.project,
        row.service,
        row.env,
        row.sha,
        row.branch,
        row.committedAt,
        row.trigger,
        row.actor,
        row.requestKey,
        row.builderDeploymentId,
        row.servingDeploymentId,
        row.version,
        row.status,
        row.error,
      );
  } catch (err) {
    if (err instanceof Error && /UNIQUE constraint failed/.test(err.message)) return false;
    throw err;
  }
  db().prepare(`DELETE FROM handoffs WHERE NOT (${IN_FLIGHT_SQL}) AND status <> 'waiting' AND id NOT IN (SELECT id FROM handoffs ORDER BY created_at DESC, id DESC LIMIT ?)`).run(KEPT);
  return true;
}

type Patch = Partial<Pick<HandoffRow, "status" | "createdAt" | "builderDeploymentId" | "version" | "servingDeploymentId" | "error">>;

/** Moves a handoff out of the state it was read in; undefined when it is not in that state any more (somebody else moved it). */
function move(row: Pick<HandoffRow, "id" | "status">, patch: Patch, now: number): HandoffRow | undefined {
  const sets = ["updated_at = ?"];
  const args: (string | number | null)[] = [now];
  for (const [column, value] of [
    ["status", patch.status],
    ["created_at", patch.createdAt],
    ["builder_deployment_id", patch.builderDeploymentId],
    ["version", patch.version],
    ["serving_deployment_id", patch.servingDeploymentId],
    ["error", patch.error],
  ] as const) {
    if (value === undefined) continue;
    sets.push(`${column} = ?`);
    args.push(value);
  }
  const done = db()
    .prepare(`UPDATE handoffs SET ${sets.join(", ")} WHERE id = ? AND status = ?`)
    .run(...args, row.id, row.status);
  return done.changes === 1 ? getHandoff(row.id) : undefined;
}

/** What the service page says about: the handoff in flight, else the latest one if it waits for its turn or failed within the day; the page decides how to say it (noticeOf). */
export function handoffForPage(servingServerId: string, ref: Ref, now: number): HandoffRow | undefined {
  const row = inFlightFor(servingServerId, ref) ?? latestHandoff(servingServerId, ref);
  if (!row) return undefined;
  if (row.status === "failed" && now - row.updatedAt > FAILURE_SHOWN_MS) return undefined;
  return row;
}

/** Writes a line of a handoff's log; a line that says again what the last one said (a wait seen at every pass) is not written twice. */
function note(id: string, phase: HandoffPhase, level: EventLevel, message: string, at: number): void {
  const last = db().prepare("SELECT seq, message FROM handoff_events WHERE handoff_id = ? ORDER BY seq DESC LIMIT 1").get(id);
  if (last?.message === message) return;
  db()
    .prepare("INSERT INTO handoff_events (handoff_id, seq, at, phase, level, message) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, Number(last?.seq ?? 0) + 1, at, phase, level, message);
}

/** The log of a handoff, oldest line first. */
export function handoffEvents(id: string): HandoffEvent[] {
  return db()
    .prepare("SELECT seq, at, phase, level, message FROM handoff_events WHERE handoff_id = ? ORDER BY seq")
    .all(id)
    .map((r) => ({ seq: Number(r.seq), at: Number(r.at), phase: r.phase as HandoffPhase, level: r.level as EventLevel, message: String(r.message) }));
}

// --- What the engine needs from outside ---------------------------------------------------------------------------------------

/** What a handoff asks of an agent. */
export type HandoffAgent = Pick<AgentClient, "get" | "send" | "exportArtifact" | "importArtifact">;

/** A registered server, as far as a handoff needs to know it. */
export type HandoffServer = Pick<ServerCredentials, "id" | "name" | "canDeploy" | "unreadable">;

export interface HandoffEnv {
  servers(): HandoffServer[];
  /** What the fleet cache says of a server; undefined for one that is not registered. */
  snapshot(serverId: string): Promise<ServerSnapshot | undefined>;
  /** The client of a server's agent, acting as `actor`; undefined when the server is not registered or its credentials cannot be read. */
  agent(serverId: string, actor: string): HandoffAgent | undefined;
  sourceFor(serverId: string): NonNullable<OpsContext["sourceFor"]>;
  audit(entry: OpAuditEntry): void;
  /** The pages that show this server's services read again. */
  announce(serverId: string): void;
  now(): number;
}

/** The label of an actor in the agent's audit log: printable ASCII only, so it can travel in a header. */
const agentActor = (actor: string): string => actor.replace(/[^\x20-\x7e]/g, "?");

export const defaultEnv: HandoffEnv = {
  servers: () => listServers().map((s) => ({ id: s.id, name: s.name, canDeploy: s.canDeploy, unreadable: getCredentials(s.id)?.unreadable })),
  snapshot: fleetSnapshot,
  agent(serverId, actor) {
    const creds = getCredentials(serverId);
    return creds && !creds.unreadable ? agentFor(creds, agentActor(actor)) : undefined;
  },
  sourceFor,
  audit: (e) => audit(e.event, e.detail, undefined, e.actor === "dashboard" ? undefined : e.actor),
  announce: (serverId) => announceChange(serverId, ["services"]),
  now: Date.now,
};

// --- The engine ----------------------------------------------------------------------------------------------------------------

/** What is running in this process, shared by every copy of this module the bundler makes (a cancel must reach the transfer it stops). */
interface Running {
  /** The transfers going on, by handoff id: a cancel aborts the one it stops. */
  transfers: Map<string, AbortController>;
  /** The handoffs a worker pass is advancing now: another pass leaves them alone. */
  advancing: Set<string>;
}
const holder = globalThis as unknown as { keelsonHandoffs?: Running; keelsonHandoffTimer?: ReturnType<typeof setInterval> };
const running = (): Running => (holder.keelsonHandoffs ??= { transfers: new Map(), advancing: new Set() });

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The agent could not be asked, or had a failure of its own: asking again later may work. */
const transient = (err: unknown): boolean => err instanceof AgentError && (err.status === 0 || err.status >= 500);

export interface Handoffs {
  host: HandoffHost;
  /** One pass of the worker: every handoff in flight is advanced as far as it can go. Never rejects. */
  tick(): Promise<void>;
}

export function createHandoffs(env: HandoffEnv = defaultEnv): Handoffs {
  const subjectOf = (row: Pick<HandoffRow, "project" | "service" | "env">): string => refKey({ project: row.project, service: row.service, env: row.env });

  /** What the serving server serves now, for the sentence that closes a failure; undefined when it cannot be read. */
  async function servingNow(row: HandoffRow): Promise<string | undefined> {
    try {
      const view = await env.agent(row.servingServerId, row.actor)?.get("GET /v2/services/{ref}", { params: { ref: subjectOf(row) }, fresh: true, signal: AbortSignal.timeout(SHORT_WAIT_MS) });
      return view?.version || undefined;
    } catch {
      return undefined;
    }
  }

  /** Ends a handoff in `failed` with what went wrong and what still serves; writes the audit line. Nothing when it was moved by someone else meanwhile (a cancel). */
  async function fail(row: HandoffRow, what: string): Promise<undefined> {
    return failWith(row, failureText(row, what, await servingNow(row)));
  }

  /** The same, with the whole sentence already made. */
  function failWith(row: HandoffRow, error: string): undefined {
    const failed = move(row, { status: "failed", error }, env.now());
    if (!failed) return undefined;
    note(row.id, phaseOf(row.status), "error", error, env.now());
    env.audit({ event: "handoff_failed", detail: `${row.servingServerName}: ${subjectOf(row)} at ${row.sha.slice(0, 7)}, built on ${row.builderServerName} (${row.id}): ${error}`, actor: row.actor });
    env.announce(row.servingServerId);
    return undefined;
  }

  /** Asks the builder to stop a build that is going; undefined when it did, else why it could not. */
  async function stopBuild(row: HandoffRow): Promise<string | undefined> {
    if (!row.builderDeploymentId) return undefined;
    const builder = env.agent(row.builderServerId, row.actor);
    if (!builder) return `${row.builderServerName} is not registered any more, so the build there could not be stopped`;
    try {
      await builder.send("POST /v2/deployments/{id}/cancel", { params: { id: row.builderDeploymentId } });
      return undefined;
    } catch (err) {
      // "conflict": the build is over already, which is what was wanted.
      if (err instanceof AgentError && err.code === "conflict") return undefined;
      if (!(err instanceof AgentError)) throw err;
      return `The build on ${row.builderServerName} could not be stopped (${err.message}): it may finish there, and its image will not be used`;
    }
  }

  // --- The states ---------------------------------------------------------------------------------------------------------------

  /** Its turn has come: from here its build is the one in flight, and its time runs. */
  function waiting(row: HandoffRow): HandoffRow | undefined {
    if (inFlightFor(row.servingServerId, row)) return undefined;
    return move(row, { status: "building", createdAt: env.now() }, env.now());
  }

  /** Asks for the build of a handoff that waited; the key makes a second ask, after a crash that lost the answer, the same build. */
  async function startWaited(row: HandoffRow): Promise<undefined> {
    const started = await startBuild(row.id, {
      serving: { id: row.servingServerId, name: row.servingServerName },
      builder: row.builderServerName,
      ref: { project: row.project, service: row.service, env: row.env },
      sha: row.sha,
      ...(row.branch ? { branch: row.branch } : {}),
      trigger: row.trigger,
      ...(row.committedAt ? { committedAt: row.committedAt } : {}),
      actor: row.actor,
    });
    if (!started.ok) return failWith(row, started.error.message);
    const asked = move(row, { builderDeploymentId: started.value.deployment.id }, env.now());
    // Cancelled while the builder was asked: the build is not wanted any more.
    if (!asked) await stopBuild({ ...row, builderDeploymentId: started.value.deployment.id });
    else {
      noteAsked(asked);
      env.announce(row.servingServerId);
    }
    return undefined;
  }

  const noteAsked = (row: HandoffRow): void =>
    note(row.id, "build", "info", `Asked ${row.builderServerName} to build ${row.sha.slice(0, 7)}${row.branch ? ` of ${row.branch}` : ""}: deployment ${row.builderDeploymentId} there. ${row.servingServerName} deploys the image once it is built and moved.`, env.now());

  async function building(row: HandoffRow): Promise<HandoffRow | undefined> {
    if (!row.builderDeploymentId) return startWaited(row);
    const builder = env.agent(row.builderServerId, row.actor);
    if (!builder) return fail(row, `${row.builderServerName} is not registered any more (or its credentials cannot be read), so the build cannot be followed`);
    let d: Deployment;
    try {
      d = await builder.get("GET /v2/deployments/{id}", { params: { id: row.builderDeploymentId }, fresh: true, signal: AbortSignal.timeout(SHORT_WAIT_MS * 3) });
    } catch (err) {
      // A builder that does not answer for a moment keeps its build: the bound is the build's time limit.
      if (transient(err)) {
        note(row.id, "build", "warn", `${row.builderServerName} does not answer (${messageOf(err)}): its build is read again in a moment.`, env.now());
        return undefined;
      }
      if (err instanceof AgentError) return fail(row, `Could not read the build on ${row.builderServerName}: ${err.message}`);
      throw err;
    }
    const verdict = judgeBuild(row, d);
    if (verdict.next === "wait") return undefined;
    if (verdict.next === "fail") return fail(row, verdict.reason);
    const next = move(row, { status: "transferring", version: verdict.version }, env.now());
    if (next) {
      note(row.id, "build", "info", `${row.builderServerName} built ${verdict.version}.`, env.now());
      env.announce(row.servingServerId);
    }
    return next;
  }

  async function transferring(row: HandoffRow): Promise<HandoffRow | undefined> {
    const builder = env.agent(row.builderServerId, row.actor);
    const serving = env.agent(row.servingServerId, row.actor);
    if (!builder) return fail(row, `${row.builderServerName} is not registered any more (or its credentials cannot be read), so its image cannot be fetched`);
    if (!serving) return fail(row, `${row.servingServerName} is not registered any more (or its credentials cannot be read), so it cannot receive the image`);
    if (!row.version) return fail(row, "The build did not name its image");
    const params: ArtifactParams = { project: row.project, service: row.service, env: row.env, version: row.version, kind: "image" };
    const controller = new AbortController();
    running().transfers.set(row.id, controller);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(TRANSFER_TIMEOUT_MS)]);
    const began = env.now();
    try {
      note(row.id, "transfer", "info", `Asking ${row.builderServerName} for ${row.version}.`, began);
      let exported: Response;
      try {
        exported = await builder.exportArtifact(params, signal);
      } catch (err) {
        return await fail(row, `${row.builderServerName} could not give the image: ${messageOf(err)}`);
      }
      const checksum = exported.headers.get("x-keelson-sha256");
      if (!exported.body || !isChecksum(checksum)) {
        await exported.body?.cancel().catch(() => {});
        return await fail(row, `${row.builderServerName} sent the image without its checksum, so it was not trusted`);
      }
      const size = Number(exported.headers.get("content-length")) || undefined;
      note(row.id, "transfer", "info", `${row.builderServerName} sends ${size ? formatBytes(size) : "the image"}, SHA-256 ${checksum}; it goes through this dashboard to ${row.servingServerName}.`, env.now());
      // The archive is piped, never held: an image is gigabytes, and the dashboard's memory is not the builder's. Its bytes are
      // counted on the way, for the lines that say how far it got.
      let sent = 0;
      const counted = exported.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, out) {
            sent += chunk.byteLength;
            out.enqueue(chunk);
          },
        }),
      );
      const archive = Readable.fromWeb(counted as unknown as NodeReadableStream<Uint8Array>);
      const progress = setInterval(() => {
        note(row.id, "transfer", "info", `${progressText(sent, size, env.now() - began)} so far.`, env.now());
        env.announce(row.servingServerId);
      }, PROGRESS_MS);
      progress.unref();
      let result: ArtifactResult;
      try {
        result = await serving.importArtifact({ ...params, sha256: checksum }, archive, signal);
      } catch (err) {
        return await fail(row, `${row.servingServerName} did not take the image: ${messageOf(err)}`);
      } finally {
        clearInterval(progress);
        archive.destroy();
      }
      note(
        row.id,
        "transfer",
        "info",
        result.existed ? `${row.servingServerName} already had this image: nothing was written.` : `${row.servingServerName} received ${progressText(result.bytes, undefined, env.now() - began)}; the SHA-256 matched and the image is loaded.`,
        env.now(),
      );
      const next = move(row, { status: "deploying" }, env.now());
      if (next) env.announce(row.servingServerId);
      return next;
    } finally {
      running().transfers.delete(row.id);
    }
  }

  async function deploying(row: HandoffRow): Promise<HandoffRow | undefined> {
    const handedOver = (deploymentId: string): HandoffRow | undefined => {
      const done = move(row, { status: "done", servingDeploymentId: deploymentId }, env.now());
      if (done) {
        note(row.id, "deploy", "info", `${row.servingServerName} started deployment ${deploymentId} of ${row.version ?? "the image"}.`, env.now());
        env.audit({ event: "handoff_done", detail: `${row.servingServerName}: ${subjectOf(row)} at ${row.sha.slice(0, 7)}, built on ${row.builderServerName} (${row.id}), deployment ${deploymentId}`, actor: row.actor });
        env.announce(row.servingServerId);
      }
      return done;
    };
    // A crash between asking for the deployment and writing its id comes back here: the row says it was asked, and it is not asked twice.
    if (row.servingDeploymentId) return handedOver(row.servingDeploymentId);
    const serving = env.agent(row.servingServerId, row.actor);
    if (!serving) return fail(row, `${row.servingServerName} is not registered any more (or its credentials cannot be read), so it cannot be asked to deploy`);
    if (!row.version) return fail(row, "The build did not name its image");
    const body: DeployRequest = { version: row.version, ...(row.branch ? { branch: row.branch } : {}), trigger: row.trigger, ...(row.committedAt ? { committed_at: row.committedAt } : {}) };
    try {
      // The image is on the engine already: nothing is pulled. The key makes a second ask, after a crash that lost the answer, the same deployment.
      const d = await serving.send("POST /v2/services/{ref}/deployments", { params: { ref: subjectOf(row) }, body, idempotencyKey: `handoff-${row.id}` });
      return handedOver(d.id);
    } catch (err) {
      if (!(err instanceof AgentError)) throw err;
      // Another deployment is running, or the agent does not answer for a moment: the image waits for it, for a while.
      if ((err.code === "busy" || transient(err)) && env.now() - row.updatedAt < DEPLOY_BUSY_MS) {
        const why = err.code === "busy" ? `${row.servingServerName} is running another deployment of ${subjectOf(row)}` : `${row.servingServerName} does not answer (${err.message})`;
        note(row.id, "deploy", "warn", `${why}: the image waits on it and the deployment is asked again in a moment.`, env.now());
        return undefined;
      }
      return fail(row, `${row.servingServerName} did not accept the deployment of the image (${row.version}, which is now on it): ${err.message}`);
    }
  }

  /** Runs a handoff as far as it can go now: each state's end is the next one's start. */
  async function advance(first: HandoffRow): Promise<void> {
    let row: HandoffRow | undefined = first;
    // The states cannot loop: at most waiting, building, transferring, deploying, done.
    for (let step = 0; row && step < 5; step++) {
      const late = overdue(row, env.now());
      if (late) {
        const note = row.status === "building" ? await stopBuild(row) : undefined;
        await fail(row, note ? `${late}. ${note}` : late);
        return;
      }
      switch (row.status) {
        case "waiting":
          row = waiting(row);
          break;
        case "building":
          row = await building(row);
          break;
        case "transferring":
          row = await transferring(row);
          break;
        case "deploying":
          row = await deploying(row);
          break;
        default:
          return;
      }
    }
  }

  async function tick(): Promise<void> {
    let rows: HandoffRow[];
    try {
      rows = [...inFlightHandoffs(), ...nextHandoffs()];
    } catch (err) {
      console.error("handoff: reading the handoffs in flight:", err);
      return;
    }
    const { advancing } = running();
    await Promise.all(
      rows
        .filter((row) => !advancing.has(row.id))
        .map(async (row) => {
          advancing.add(row.id);
          try {
            await advance(row);
          } catch (err) {
            // A bug or a full disk must not stop the others, nor the next pass: the row stays where it was and is tried again, until its age ends it.
            console.error(`handoff ${row.id}:`, err);
          } finally {
            advancing.delete(row.id);
          }
        }),
    );
  }

  // --- Starting and stopping --------------------------------------------------------------------------------------------------

  async function checkBuilder(request: HandoffRequest): Promise<{ id: string; name: string } | { refusal: Refusal }> {
    const found = env.servers().find((s) => s.name === request.builder);
    const snapshot = found ? await env.snapshot(found.id) : undefined;
    const check: BuilderCheck = {
      name: request.builder,
      servingName: request.serving.name,
      registered: found !== undefined,
      isServing: found?.id === request.serving.id,
      unreadable: found?.unreadable === true,
      canDeploy: found?.canDeploy === true,
      reach: snapshot?.reach ?? "loading",
      ...(snapshot?.error ? { reachError: snapshot.error } : {}),
      readOnly: snapshot?.info?.read_only === true,
      ...(snapshot?.system?.engine_error ? { engineError: snapshot.system.engine_error } : {}),
      buildSlots: snapshot?.system?.build.parallel ?? 1,
    };
    const refusal = builderRefusal(check);
    return refusal || !found ? { refusal: refusal ?? { code: "conflict", message: "no such server" } } : { id: found.id, name: found.name };
  }

  /** Checks the builder and starts the build of a handoff there, or says why nothing was started. */
  async function startBuild(id: string, request: HandoffRequest): Promise<OpResult<{ builder: { id: string; name: string }; deployment: Deployment }>> {
    const stays = `${request.serving.name} is untouched: it still serves what it served before.`;
    const checked = await checkBuilder(request);
    if ("refusal" in checked) return failure(checked.refusal.code, checked.refusal.message, checked.refusal.code === "unavailable" ? 503 : 409);
    const builder = env.agent(checked.id, request.actor);
    if (!builder) return failure("conflict", `The credentials of ${checked.name} cannot be read. ${stays}`, 409);
    const serving = env.agent(request.serving.id, request.actor);
    if (!serving) return failure("conflict", `The credentials of ${request.serving.name} cannot be read. ${stays}`, 409);

    // The builder builds from its own copy of the project's file: one that differs from the serving server's would build an
    // image from another recipe (other build arguments, another Dockerfile), and nothing would say so.
    try {
      const [mine, theirs] = await Promise.all(
        [serving, builder].map((a) => a.get("GET /v2/projects/{project}/config", { params: { project: request.ref.project }, fresh: true, signal: AbortSignal.timeout(SHORT_WAIT_MS) })),
      );
      if (mine.hash !== theirs.hash)
        return failure("conflict", `The file of ${request.ref.project} on ${checked.name} differs from the one on ${request.serving.name}, and ${checked.name} builds from its own. Make the two the same (Configuration on each), then deploy again. ${stays}`, 409);
    } catch (err) {
      const refused = fromError(err);
      if (refused.ok) return refused;
      return { ok: false, error: { ...refused.error, message: `The files of ${request.ref.project} could not be compared before the build: ${refused.error.message}. ${stays}` } };
    }

    try {
      // The builder gets the commit and where to download it from, exactly as a server that builds for itself would.
      const source = await env.sourceFor(checked.id)(request.ref, request.sha);
      const deployment = await builder.send("POST /v2/services/{ref}/deployments", {
        params: { ref: refKey(request.ref) },
        body: { sha: request.sha, ...(request.branch ? { branch: request.branch } : {}), ...(source ? { source } : {}), trigger: request.trigger, ...(request.committedAt ? { committed_at: request.committedAt } : {}) },
        idempotencyKey: `${id}-build`,
      });
      return ok({ builder: checked, deployment });
    } catch (err) {
      const refused = fromError(err);
      if (refused.ok) return refused;
      return { ok: false, error: { ...refused.error, message: `The build could not start on ${checked.name}: ${refused.error.message}. ${stays}` } };
    }
  }

  const newRow = (id: string, request: HandoffRequest, builder: { id: string; name: string }, over: Pick<HandoffRow, "status" | "builderDeploymentId">): HandoffRow => ({
    id,
    createdAt: env.now(),
    updatedAt: env.now(),
    servingServerId: request.serving.id,
    servingServerName: request.serving.name,
    builderServerId: builder.id,
    builderServerName: builder.name,
    ...request.ref,
    sha: request.sha,
    branch: request.branch ?? null,
    committedAt: request.committedAt ?? null,
    trigger: request.trigger,
    actor: request.actor,
    requestKey: request.idempotencyKey ?? null,
    servingDeploymentId: null,
    version: null,
    error: null,
    ...over,
  });

  /** The commit that waited is not the newest any more: it will not be built. */
  function replaceWaiting(row: HandoffRow, by: string): void {
    const error = `${by.slice(0, 7)} came in before its turn and took its place.`;
    if (move(row, { status: "cancelled", error }, env.now())) note(row.id, "build", "warn", error, env.now());
  }

  /** Puts a commit behind the build in flight. One waits at a time: what was waiting for the same turn is older, and is replaced. */
  async function wait(request: HandoffRequest, waits: HandoffRow | undefined): Promise<OpResult<Handoff>> {
    const checked = env.servers().find((s) => s.name === request.builder);
    if (!checked) {
      const known = await checkBuilder(request);
      return failure("conflict", "refusal" in known ? known.refusal.message : "No such server.", 409);
    }
    if (waits) replaceWaiting(waits, request.sha);
    const row = newRow(`h-${randomBytes(6).toString("hex")}`, request, checked, { status: "waiting", builderDeploymentId: null });
    if (!insertHandoff(row)) return failure("conflict", `Another commit of ${refKey(request.ref)} was put in line at the same moment. ${request.serving.name} is untouched.`, 409);
    note(row.id, "build", "info", `${row.sha.slice(0, 7)} waits for the build of ${subjectOf(row)} already running on ${row.builderServerName}.`, row.createdAt);
    env.announce(request.serving.id);
    return ok(toView(row));
  }

  async function start(request: HandoffRequest): Promise<OpResult<Handoff>> {
    const inFlight = inFlightFor(request.serving.id, request.ref);
    const waits = waitingFor(request.serving.id, request.ref);
    // The same request again (a retry whose answer was lost), or the same commit from elsewhere, is the same handoff.
    const same = [inFlight, waits].find((row) => row && (row.sha === request.sha || (request.idempotencyKey !== undefined && row.requestKey === request.idempotencyKey)));
    if (same) return ok(toView(same));
    if (inFlight) return wait(request, waits);

    const id = `h-${randomBytes(6).toString("hex")}`;
    const started = await startBuild(id, request);
    if (!started.ok) return started;
    const row = newRow(id, request, started.value.builder, { status: "building", builderDeploymentId: started.value.deployment.id });
    if (!insertHandoff(row)) {
      // Another request got in between the check and the write: the build just started is not wanted now, and has its turn after.
      await stopBuild(row).catch(() => undefined);
      return wait(request, waitingFor(request.serving.id, request.ref));
    }
    if (waits) replaceWaiting(waits, request.sha);
    noteAsked(row);
    env.announce(request.serving.id);
    return ok(toView(row));
  }

  async function cancel(id: string, serving: { id: string; name: string }): Promise<OpResult<Handoff>> {
    const row = getHandoff(id);
    if (!row || row.servingServerId !== serving.id) return failure("not_found", "No such handoff on this server.", 404);
    if (!canCancel(row.status)) {
      const why = row.status === "deploying" || row.status === "done" ? `its image is already handed to ${row.servingServerName} for deployment${row.servingDeploymentId ? `: cancel deployment ${row.servingDeploymentId} there instead` : ""}` : `it is already ${row.status}`;
      return failure("conflict", `This handoff cannot be cancelled: ${why}.`, 409);
    }
    const cancelled = move(row, { status: "cancelled" }, env.now());
    if (!cancelled) return failure("conflict", "This handoff moved on at the same moment: read it again.", 409);
    running().transfers.get(id)?.abort();
    const stopped = row.status === "building" ? await stopBuild(row) : undefined;
    note(id, phaseOf(row.status), "warn", stopped ? `Cancelled. ${stopped}.` : "Cancelled.", env.now());
    const final = (stopped ? move(cancelled, { error: stopped }, env.now()) : undefined) ?? cancelled;
    env.announce(serving.id);
    return ok(toView(final));
  }

  return { host: { start, cancel }, tick };
}

// --- The default engine, and the worker ------------------------------------------------------------------------------------

let engine: Handoffs | undefined;

/** The engine of this dashboard: the one every context hands builds to, and the worker advances. */
export const handoffs = (): Handoffs => (engine ??= createHandoffs());

/** What contexts put in `OpsContext.handoff`. */
export const handoffHost = (): HandoffHost => handoffs().host;

/** Starts the worker that advances the handoffs in flight, once per process; the first pass is at once, so a restart resumes what it interrupted. */
export function startHandoffWorker(): void {
  if (holder.keelsonHandoffTimer) return;
  void handoffs().tick();
  holder.keelsonHandoffTimer = setInterval(() => void handoffs().tick(), TICK_MS);
  holder.keelsonHandoffTimer.unref();
}
