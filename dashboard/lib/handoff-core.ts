import type { DeploymentStatus, EventLevel, Ref } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { spanText } from "@/lib/attention-core";
import { formatBytes } from "@/lib/format";
import { deploymentHref } from "@/lib/nav-core";

// A deployment of a commit whose service builds on another server (`build.on`) is a handoff: the builder builds the image,
// the dashboard moves it to the server that runs the service, and that server deploys it as it deploys anything. This file
// is the pure part: the states, what each one waits for, what to do with what the builder says, and the sentences that tell
// an operator where things are and what still serves. lib/handoff.ts does the reading, the writing and the moving.

export const HANDOFF_STATUSES = ["waiting", "building", "transferring", "deploying", "done", "failed", "cancelled"] as const;
export type HandoffStatus = (typeof HANDOFF_STATUSES)[number];

/** The states that still have work to do. */
export const IN_FLIGHT: readonly HandoffStatus[] = ["waiting", "building", "transferring", "deploying"];

export const isInFlight = (status: HandoffStatus): boolean => IN_FLIGHT.includes(status);

/** Whether an operator may stop it: once the serving server has been asked to deploy, that deployment is the one to cancel. */
export const canCancel = (status: HandoffStatus): boolean => status === "waiting" || status === "building" || status === "transferring";

/** How long a build may run before the handoff gives up: a hung builder must not hold the service's one slot for ever. */
export const BUILD_TIMEOUT_MS = 2 * 60 * 60 * 1000;
/** How long the image may take to cross, one attempt (a process that is restarted begins the transfer again). */
export const TRANSFER_TIMEOUT_MS = 60 * 60 * 1000;
/** How long the serving server may keep answering "busy" to the deployment of an image that is already on it. */
export const DEPLOY_BUSY_MS = 10 * 60 * 1000;
/** The longest a handoff may be in flight, whatever state it is in. */
export const HANDOFF_MAX_AGE_MS = BUILD_TIMEOUT_MS + TRANSFER_TIMEOUT_MS + DEPLOY_BUSY_MS;
/** A failed handoff is still shown on the service page for this long. */
export const FAILURE_SHOWN_MS = 24 * 60 * 60 * 1000;

/** What the database holds: one attempt to carry a commit from the builder to the server that runs the service. */
export interface HandoffRow {
  id: string;
  createdAt: number;
  updatedAt: number;
  servingServerId: string;
  servingServerName: string;
  builderServerId: string;
  builderServerName: string;
  project: string;
  service: string;
  env: string;
  sha: string;
  branch: string | null;
  committedAt: string | null;
  trigger: string;
  actor: string;
  requestKey: string | null;
  builderDeploymentId: string | null;
  servingDeploymentId: string | null;
  /** The image reference the builder's deployment ended with; absent while it builds. */
  version: string | null;
  status: HandoffStatus;
  error: string | null;
}

/** The part of a handoff a line of its log belongs to. */
export type HandoffPhase = "build" | "transfer" | "deploy";

/** A line of a handoff's log: what the dashboard did, as it did it. */
export interface HandoffEvent {
  seq: number;
  at: number;
  phase: HandoffPhase;
  level: EventLevel;
  message: string;
}

/** The phase a handoff in this state is in: where a line written now belongs. */
export const phaseOf = (status: HandoffStatus): HandoffPhase => (status === "building" || status === "waiting" ? "build" : status === "transferring" ? "transfer" : "deploy");

/** How much of an image crossed and how fast: "312.4 MiB of 1.2 GiB (26 %), 48.1 MiB/s". */
export function progressText(bytes: number, total: number | undefined, ms: number): string {
  const rate = `${formatBytes(Math.round(bytes / Math.max(ms / 1000, 0.001)))}/s`;
  return total ? `${formatBytes(bytes)} of ${formatBytes(total)} (${Math.floor((bytes / total) * 100)} %), ${rate}` : `${formatBytes(bytes)}, ${rate}`;
}

/** The handoff as the operator API and the pages tell it. */
export interface Handoff {
  /** Tells it apart from a deployment where an operation answers with either. */
  kind: "handoff";
  id: string;
  status: HandoffStatus;
  /** `project/service@env`. */
  ref: string;
  sha: string;
  branch?: string;
  serving: { id: string; name: string; deployment_id?: string };
  builder: { id: string; name: string; deployment_id?: string };
  /** The image reference, once the build has one. */
  version?: string;
  /** Why it failed; for a cancelled one, what could not be undone. */
  error?: string;
  /** Where it is, in a sentence. */
  message: string;
  created_at: string;
  updated_at: string;
}

export const isHandoff = (v: unknown): v is Handoff => typeof v === "object" && v !== null && "kind" in v && v.kind === "handoff";

/** An id is one the dashboard made: short, and it cannot climb a path. */
export const HANDOFF_ID = /^h-[0-9a-f]{12}$/;

const refOf = (row: Pick<HandoffRow, "project" | "service" | "env">): Ref => ({ project: row.project, service: row.service, env: row.env });
const subject = (row: Pick<HandoffRow, "project" | "service" | "env">): string => refKey(refOf(row));
const short = (sha: string): string => sha.slice(0, 7);

/** Where a handoff is, in a sentence: never claims more than has happened. */
export function messageOf(row: HandoffRow): string {
  switch (row.status) {
    case "waiting":
      return `Waiting for the build of ${row.service} already running on ${row.builderServerName}; ${short(row.sha)} is built next`;
    case "building":
      return `Building ${row.service} on ${row.builderServerName}; ${row.servingServerName} is not touched until the image is ready`;
    case "transferring":
      return `Sending the image of ${row.service} from ${row.builderServerName} to ${row.servingServerName}`;
    case "deploying":
      return `Asking ${row.servingServerName} to deploy the image of ${row.service}`;
    case "done":
      return `Built on ${row.builderServerName}; ${row.servingServerName} is deploying ${row.service}`;
    case "cancelled":
      return `Cancelled: ${row.servingServerName} is untouched`;
    case "failed":
      return row.error ?? `Failed: ${row.servingServerName} is untouched`;
  }
}

export function toView(row: HandoffRow): Handoff {
  return {
    kind: "handoff",
    id: row.id,
    status: row.status,
    ref: subject(row),
    sha: row.sha,
    ...(row.branch ? { branch: row.branch } : {}),
    serving: { id: row.servingServerId, name: row.servingServerName, ...(row.servingDeploymentId ? { deployment_id: row.servingDeploymentId } : {}) },
    builder: { id: row.builderServerId, name: row.builderServerName, ...(row.builderDeploymentId ? { deployment_id: row.builderDeploymentId } : {}) },
    ...(row.version ? { version: row.version } : {}),
    ...(row.error ? { error: row.error } : {}),
    message: messageOf(row),
    created_at: new Date(row.createdAt).toISOString(),
    updated_at: new Date(row.updatedAt).toISOString(),
  };
}

// --- What still serves ---------------------------------------------------------------------------------------------------------

/** The end of every failure: the serving server was not touched, or what it is serving. `serving` is its version when known. */
export function stillServes(row: Pick<HandoffRow, "servingServerName" | "service" | "env">, serving?: string): string {
  return serving ? `${row.servingServerName} still serves ${serving} for ${row.service} in ${row.env}.` : `${row.servingServerName} was not touched: ${row.service} serves what it served before.`;
}

/** A failure, as the row's error: what went wrong at which step, then what still serves. */
export const failureText = (row: Pick<HandoffRow, "servingServerName" | "service" | "env">, what: string, serving?: string): string => `${what.replace(/[.\s]+$/, "")}. ${stillServes(row, serving)}`;

// --- The builder ----------------------------------------------------------------------------------------------------------------

/** What is known about the server `build.on` names, when a handoff is about to start. */
export interface BuilderCheck {
  /** The name `build.on` gives. */
  name: string;
  /** The name of the server that runs the service. */
  servingName: string;
  /** A server of this name is registered in the dashboard. */
  registered: boolean;
  /** It is the server that runs the service. */
  isServing: boolean;
  /** Its stored credentials could not be read. */
  unreadable: boolean;
  /** It was given a deploy secret. */
  canDeploy: boolean;
  /** What the fleet cache says of its agent. */
  reach: "up" | "down" | "loading";
  reachError?: string;
  /** The agent has no engine to act with. */
  readOnly: boolean;
  /** The engine did not answer. */
  engineError?: string;
  /** How many builds it runs at once (0 = it does not build). */
  buildSlots: number;
}

export interface Refusal {
  /** `unavailable` when it may work again on its own, `conflict` when somebody has to change something. */
  code: "unavailable" | "conflict";
  message: string;
}

/** Why the builder cannot build now, or undefined when it can. Said before anything is asked of anybody. */
export function builderRefusal(c: BuilderCheck): Refusal | undefined {
  const refuse = (code: Refusal["code"], why: string): Refusal => ({ code, message: `This service is built on ${c.name} (build.on) and ${why} ${c.servingName} is untouched: it still serves what it served before.` });
  if (!c.registered) return refuse("conflict", `no server named ${c.name} is registered in this dashboard.`);
  if (c.isServing) return refuse("conflict", `${c.name} is the server that runs it: build.on must name another server.`);
  if (c.unreadable) return refuse("conflict", `the stored credentials of ${c.name} cannot be read (the master key does not match the one they were saved with).`);
  if (!c.canDeploy) return refuse("conflict", `${c.name} has no deploy secret in this dashboard, so it cannot be asked to build.`);
  if (c.reach !== "up") return refuse("unavailable", `${c.name} does not answer${c.reachError ? ` (${c.reachError})` : ""}.`);
  if (c.readOnly) return refuse("conflict", `the agent of ${c.name} is read-only (it has no engine to act with).`);
  if (c.engineError) return refuse("conflict", `the engine of ${c.name} does not answer (${c.engineError}).`);
  if (c.buildSlots < 1) return refuse("conflict", `${c.name} is set to run no builds.`);
  return undefined;
}

/** What the builder's deployment says about the build, as the handoff's next move. */
export type BuildVerdict = { next: "wait" } | { next: "transfer"; version: string } | { next: "fail"; reason: string };

/** The builder's deployment is a normal one: it ends `succeeded` with the image reference as its version, or ends otherwise with an error. */
export function judgeBuild(row: Pick<HandoffRow, "builderServerName">, d: { status: DeploymentStatus; version?: string; error?: string }): BuildVerdict {
  switch (d.status) {
    case "pending":
    case "running":
      return { next: "wait" };
    case "succeeded":
      return d.version ? { next: "transfer", version: d.version } : { next: "fail", reason: `The build on ${row.builderServerName} finished without naming an image` };
    case "cancelled":
      return { next: "fail", reason: `The build on ${row.builderServerName} was cancelled${d.error ? ` (${d.error})` : ""}` };
    case "blocked":
      return { next: "fail", reason: `The build on ${row.builderServerName} is blocked${d.error ? `: ${d.error}` : ""}` };
    default:
      return { next: "fail", reason: `The build failed on ${row.builderServerName}${d.error ? `: ${d.error}` : ""}` };
  }
}

/** Why a handoff in flight has run too long, or undefined while it is within its bounds. */
export function overdue(row: Pick<HandoffRow, "status" | "createdAt" | "builderServerName">, now: number): string | undefined {
  // One that waits is bounded by the one it waits for; its own time starts when its build does.
  if (row.status === "waiting") return undefined;
  const age = now - row.createdAt;
  if (row.status === "building" && age > BUILD_TIMEOUT_MS) return `The build on ${row.builderServerName} did not finish within ${BUILD_TIMEOUT_MS / 3_600_000} hours and was given up`;
  if (age > HANDOFF_MAX_AGE_MS) return "The handoff ran for more than 3 hours and was given up";
  return undefined;
}

/** The sha-256 an export announces: 64 lowercase hexadecimal characters. */
export const isChecksum = (s: string | null): s is string => s !== null && /^[0-9a-f]{64}$/.test(s);

// --- The page ------------------------------------------------------------------------------------------------------------------

export interface HandoffNoticeView {
  tone: "info" | "danger";
  title: string;
  /** The sentence under the title. */
  text: string;
  /** The builder's deployment, where its log is; absent for a failure that has none to show. */
  link?: { label: string; href: string };
  /** The handoff can be stopped. */
  cancelable: boolean;
}

/** What the service page says about its latest handoff: one in flight, or one that failed within the last day; nothing otherwise. `next` is the commit that waits for it. */
export function noticeOf(row: HandoffRow | undefined, now: number, next?: Pick<HandoffRow, "sha">): HandoffNoticeView | undefined {
  if (!row) return undefined;
  const link = row.builderDeploymentId ? { label: `View the build on ${row.builderServerName}`, href: deploymentHref(row.builderDeploymentId, row.builderServerId) } : undefined;
  if (row.status === "failed") {
    if (now - row.updatedAt > FAILURE_SHOWN_MS) return undefined;
    return { tone: "danger", title: `The build of ${short(row.sha)} was not deployed`, text: row.error ?? `The handoff failed. ${stillServes(row)}`, ...(link ? { link } : {}), cancelable: false };
  }
  if (!isInFlight(row.status)) return undefined;
  const since = spanText(now - row.createdAt);
  const where: Record<"waiting" | "building" | "transferring" | "deploying", string> = {
    waiting: `${short(row.sha)} is built on ${row.builderServerName} in a moment. ${row.servingServerName} keeps serving what it serves.`,
    building: `Building ${short(row.sha)} on ${row.builderServerName} for ${since}. ${row.servingServerName} keeps serving what it serves until the image is ready.`,
    transferring: `Built on ${row.builderServerName}; sending the image to ${row.servingServerName} (started ${since} ago).`,
    deploying: `Built on ${row.builderServerName}; asking ${row.servingServerName} to deploy it (started ${since} ago).`,
  };
  return {
    tone: "info",
    title: row.status === "waiting" ? "The next build is about to start" : row.status === "building" ? `Building on ${row.builderServerName}` : row.status === "transferring" ? "Sending the image" : "Starting the deployment",
    text: `${where[row.status as keyof typeof where]}${next ? ` ${short(next.sha)} came in meanwhile and is built right after.` : ""}`,
    ...(link ? { link } : {}),
    cancelable: canCancel(row.status),
  };
}

/** What a toast or a delivery line says when a commit was handed to a builder instead of deployed: truthful about what has not happened yet. */
export function startedText(h: Pick<Handoff, "builder" | "sha" | "status">): string {
  if (h.status === "waiting") return `${short(h.sha)} is next: it is built on ${h.builder.name} when the build in progress is over`;
  return `Building ${short(h.sha)} on ${h.builder.name}`;
}
