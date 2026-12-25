import type { Deployment, Event, Ref, Step, StepName } from "@/contract/types";
import { stepRows, type LogSection, type StepRow } from "@/lib/deployment-view-core";
import { duration } from "@/lib/format";
import { type HandoffEvent, type HandoffPhase, type HandoffRow, isInFlight, messageOf } from "@/lib/handoff-core";
import { triggerLabel } from "@/lib/labels-core";
import { deploymentStatus, type StatusView } from "@/lib/status-core";

// One pipeline of a service: everything that happened between a trigger (a push, a click, an API call) and what serves at the
// end, cut into jobs that each run in one place. A commit built on another server (`build.on`) is several records on the
// way — a deployment on the builder, a handoff in the dashboard, a deployment on the server that runs the service — and the
// operator sees one thing: Build (where, how long), Transfer (from where to where), Roll out (where, each step). Pure.

export type JobKey = "build" | "transfer" | "rollout";

/** The steps of a deployment that make the version, and those that put it in service. */
export const BUILD_STEPS: readonly StepName[] = ["source", "before_build", "build"];
export const ROLLOUT_STEPS: readonly StepName[] = ["scan", "before_activate", "activate", "verify", "after_activate", "live"];

/** A deployment as one server answered it. */
export interface Located {
  serverId: string;
  serverName: string;
  deployment: Deployment;
}

/** A push the GitHub App received for this pipeline. */
export interface PushInfo {
  repo: string;
  branch: string;
  sha: string;
  at: number;
}

export interface PipelineInput {
  /** The deployment that changes what serves; absent while a handoff still builds or moves the image. */
  serving?: Located;
  /** The deployment of the builder (`build.on`), when the image was built on another server. */
  builder?: Located;
  handoff?: HandoffRow;
  /** The handoff's own log: what the dashboard did between the build and the deployment. */
  handoffLog?: readonly HandoffEvent[];
  push?: PushInfo;
}

export interface Job {
  key: JobKey;
  label: string;
  /** Where it runs: a server, or the way between two. */
  where: string;
  serverId?: string;
  view: StatusView;
  /** False for a job that has not started yet. */
  reached: boolean;
  took?: string;
  steps: StepRow[];
  /** The log of the job: a deployment's, kept to the job's steps, or the lines the dashboard wrote for the transfer. */
  log?: JobLog;
  /** What the job made or moved: an image, a version. */
  output?: string;
  /** Why it failed, or what it is doing, in a sentence. */
  note?: string;
}

export type JobLog =
  | { kind: "deployment"; serverId: string; deploymentId: string; steps: readonly StepName[]; live: boolean }
  | { kind: "handoff"; sections: LogSection[]; live: boolean; empty: string };

export interface Pipeline {
  /** The id the page is reached by: the serving deployment's, else the handoff's. */
  id: string;
  ref: Ref;
  view: StatusView;
  live: boolean;
  trigger: string;
  actor?: string;
  commit?: { sha: string; short: string; branch?: string; url?: string };
  pushedAt?: number;
  createdAt: string;
  finishedAt?: string;
  took?: string;
  jobs: Job[];
  error?: string;
}

const DONE: StatusView = { tone: "success", label: "Succeeded" };
const WAITING: StatusView = { tone: "muted", label: "Not started" };
const RUNNING: StatusView = { tone: "info", label: "In progress", live: true };
const FAILED: StatusView = { tone: "danger", label: "Failed" };
const CANCELLED: StatusView = { tone: "muted", label: "Cancelled" };

const of = (steps: readonly Step[], names: readonly StepName[]): Step[] => steps.filter((s) => names.includes(s.name));
const ran = (steps: readonly Step[]): Step[] => steps.filter((s) => s.status !== "skipped");

/** The status of a job from its steps: failed if one failed, in progress if one runs, done once every step it reached is over. */
function stepsView(steps: readonly Step[]): StatusView {
  if (steps.some((s) => s.status === "failed")) return FAILED;
  if (steps.some((s) => s.status === "running")) return RUNNING;
  const reached = ran(steps);
  if (reached.length === 0 || reached.every((s) => s.status === "pending")) return WAITING;
  if (reached.some((s) => s.status === "pending")) return RUNNING;
  return DONE;
}

/** When the first reached step began and the last one ended. */
function span(steps: readonly Step[]): { start?: string; end?: string } {
  const reached = ran(steps).filter((s) => s.started_at);
  if (reached.length === 0) return {};
  const end = reached.every((s) => s.finished_at) ? reached[reached.length - 1].finished_at : undefined;
  return { start: reached[0].started_at, ...(end ? { end } : {}) };
}

function buildJob(src: Located, wholeDeployment: boolean, now: number): Job {
  const d = src.deployment;
  const steps = of(d.steps, BUILD_STEPS);
  // The builder's deployment is the build: its own status says how it ended (a cancel, a failure before any step).
  const view = wholeDeployment ? deploymentStatus(d.status) : stepsView(steps);
  const { start, end } = wholeDeployment ? { start: d.started_at, end: d.finished_at } : span(steps);
  return {
    key: "build",
    label: "Build",
    where: src.serverName,
    serverId: src.serverId,
    view: view.label === "Deploying" ? { ...view, label: "Building" } : view,
    reached: start !== undefined,
    ...(start ? { took: duration(start, end, now) } : {}),
    steps: stepRows(ran(steps), now),
    log: { kind: "deployment", serverId: src.serverId, deploymentId: d.id, steps: wholeDeployment ? [...BUILD_STEPS, ...ROLLOUT_STEPS] : BUILD_STEPS, live: d.status === "pending" || d.status === "running" },
    ...(view.tone === "success" && d.version ? { output: d.version } : {}),
    ...(d.error && view.tone === "danger" ? { note: d.error } : {}),
  };
}

/** `buildApart`: the build steps are shown as their own job, so the roll out keeps only the steps that put the version in service. */
function rolloutJob(src: Located, buildApart: boolean, now: number): Job {
  const d = src.deployment;
  const names = buildApart ? ROLLOUT_STEPS : [...BUILD_STEPS, ...ROLLOUT_STEPS];
  const steps = of(d.steps, names);
  const view = deploymentStatus(d.status, { waitingFor: d.waiting_for, trigger: d.trigger, version: d.version });
  return {
    key: "rollout",
    label: "Roll out",
    where: src.serverName,
    serverId: src.serverId,
    view,
    reached: d.started_at !== undefined,
    ...(d.started_at ? { took: duration(d.started_at, d.finished_at, now) } : {}),
    steps: stepRows(ran(steps), now),
    log: { kind: "deployment", serverId: src.serverId, deploymentId: d.id, steps: names, live: d.status === "pending" || d.status === "running" },
    ...(d.status === "succeeded" ? { output: d.version } : {}),
    ...(d.error ? { note: d.error } : {}),
  };
}

/** The lines of a handoff's log in sections, one per run of lines of the same phase, named by where it happened. */
export function handoffSections(h: Pick<HandoffRow, "builderServerName" | "servingServerName">, events: readonly HandoffEvent[]): LogSection[] {
  const label: Record<HandoffPhase, string> = { build: `Build on ${h.builderServerName}`, transfer: `Transfer to ${h.servingServerName}`, deploy: `Hand over to ${h.servingServerName}` };
  const out: (LogSection & { phase: HandoffPhase })[] = [];
  for (const e of events) {
    const line: Event = { seq: e.seq, time: new Date(e.at).toISOString(), level: e.level, message: e.message };
    const last = out[out.length - 1];
    if (last?.phase === e.phase) last.lines.push(line);
    else out.push({ phase: e.phase, label: label[e.phase], lines: [line] });
  }
  return out;
}

/**
 * The image crossing from the builder to the server that runs the service. Its time is the one its own lines say (the
 * first and the last of the transfer); a handoff from before they were written is timed from the end of the build to the
 * deployment.
 */
function transferJob(h: HandoffRow, events: readonly HandoffEvent[], builder: Located | undefined, serving: Located | undefined, now: number): Job {
  const moved = events.filter((e) => e.phase === "transfer");
  const iso = (at: number): string => new Date(at).toISOString();
  const start = moved.length > 0 ? iso(moved[0].at) : builder?.deployment.finished_at;
  const end = h.status === "transferring" ? undefined : moved.length > 0 ? iso(moved[moved.length - 1].at) : serving?.deployment.created_at;
  let view: StatusView;
  switch (h.status) {
    case "waiting":
    case "building":
      view = WAITING;
      break;
    case "transferring":
      view = RUNNING;
      break;
    case "failed":
      view = serving ? DONE : builder?.deployment.status === "succeeded" ? FAILED : WAITING;
      break;
    case "cancelled":
      view = serving ? DONE : CANCELLED;
      break;
    default:
      view = DONE;
  }
  return {
    key: "transfer",
    label: "Transfer",
    where: `${h.builderServerName} → ${h.servingServerName}`,
    view,
    reached: h.status !== "building" && h.status !== "waiting",
    ...(start && (end || h.status === "transferring") ? { took: duration(start, end, now) } : {}),
    steps: [],
    log: {
      kind: "handoff",
      sections: handoffSections(h, events),
      live: isInFlight(h.status),
      empty: isInFlight(h.status) ? "Waiting for the first line…" : "This handoff ran before the dashboard wrote a log of its transfers.",
    },
    ...(h.version ? { output: h.version } : {}),
    ...(view === FAILED || view === RUNNING ? { note: messageOf(h) } : {}),
  };
}

/** The pipeline the records make together. One of serving or handoff must be given. */
export function pipelineOf(input: PipelineInput, now: number): Pipeline {
  const { serving, builder, handoff: h, handoffLog = [], push } = input;
  const main = serving?.deployment ?? builder?.deployment;
  if (!h && !serving) throw new Error("a pipeline needs its deployment or its handoff");
  const ref: Ref = serving ? { project: serving.deployment.project, service: serving.deployment.service, env: serving.deployment.env } : { project: h!.project, service: h!.service, env: h!.env };

  const jobs: Job[] = [];
  if (h) {
    if (builder) jobs.push(buildJob(builder, true, now));
    else
      jobs.push({ key: "build", label: "Build", where: h.builderServerName, serverId: h.builderServerId, view: h.status === "building" ? RUNNING : WAITING, reached: h.status === "building", steps: [] });
    jobs.push(transferJob(h, handoffLog, builder, serving, now));
    if (serving) jobs.push(rolloutJob(serving, true, now));
    else jobs.push({ key: "rollout", label: "Roll out", where: h.servingServerName, serverId: h.servingServerId, view: WAITING, reached: false, steps: [] });
  } else if (serving) {
    // A deployment that built its version here shows the build as its own job; one that deployed a version that exists
    // (an image tag, a rollback) is only a roll out.
    const built = ran(of(serving.deployment.steps, BUILD_STEPS)).length > 0;
    if (built) {
      jobs.push(buildJob(serving, false, now));
      jobs.push(rolloutJob(serving, true, now));
    } else jobs.push(rolloutJob(serving, false, now));
  }

  // The pipeline is over when the serving deployment is, or when the handoff stopped before it.
  let view: StatusView;
  if (serving) view = deploymentStatus(serving.deployment.status, { waitingFor: serving.deployment.waiting_for, trigger: serving.deployment.trigger, version: serving.deployment.version });
  else if (h!.status === "failed") view = FAILED;
  else if (h!.status === "cancelled") view = CANCELLED;
  else if (h!.status === "waiting") view = { tone: "muted", label: "Next to build", live: true };
  else view = { tone: "info", label: h!.status === "building" ? "Building" : "Transferring", live: true };
  const live = view.live === true || (h !== undefined && isInFlight(h.status) && !serving);

  const sha = serving?.deployment.commit_sha ?? h?.sha ?? builder?.deployment.commit_sha;
  const branch = serving?.deployment.branch ?? h?.branch ?? push?.branch ?? undefined;
  const createdAt = h ? new Date(h.createdAt).toISOString() : main!.created_at;
  const finishedAt = serving?.deployment.finished_at ?? (h && !isInFlight(h.status) ? new Date(h.updatedAt).toISOString() : undefined);
  const firstStart = builder?.deployment.started_at ?? serving?.deployment.started_at;
  const trigger = h?.trigger ?? serving!.deployment.trigger;
  const actor = h?.actor ?? serving?.deployment.actor;

  return {
    id: serving?.deployment.id ?? h!.id,
    ref,
    view,
    live,
    trigger: push ? `Push to ${push.branch}` : trigger === "push" && branch ? `Push to ${branch}` : triggerLabel(trigger),
    ...(actor ? { actor } : {}),
    ...(sha ? { commit: { sha, short: sha.slice(0, 7), ...(branch ? { branch } : {}), ...(push ? { url: `https://github.com/${push.repo}/commit/${sha}` } : {}) } } : {}),
    ...(push ? { pushedAt: push.at } : {}),
    createdAt,
    ...(finishedAt ? { finishedAt } : {}),
    ...(firstStart ? { took: duration(firstStart, finishedAt, now) } : {}),
    jobs,
    ...(serving?.deployment.error ? { error: serving.deployment.error } : h?.status === "failed" && h.error ? { error: h.error } : {}),
  };
}

/** The job the page opens: the one asked for, else the one that failed, else the one running, else the last reached. */
export function focusedJob(jobs: readonly Job[], asked?: string): Job | undefined {
  return (
    jobs.find((j) => j.key === asked) ??
    jobs.find((j) => j.view.tone === "danger") ??
    jobs.find((j) => j.view.live) ??
    [...jobs].reverse().find((j) => j.reached) ??
    jobs[0]
  );
}
