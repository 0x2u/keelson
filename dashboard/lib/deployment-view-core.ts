import type { Deployment, DeploymentSummary, Event, Step, StepName } from "@/contract/types";
import { approvalRefusal, neededOf, votesOf } from "@/lib/approval-core";
import { duration } from "@/lib/format";
import { READ_ONLY_REASON } from "@/lib/gate-core";
import { triggerLabel } from "@/lib/labels-core";
import { phaseLabel } from "@/lib/service-view-core";
import { deploymentStatus, stepStatus, type StatusView } from "@/lib/status-core";

// What a deployment's page says: its steps with their time, why a pending one waits, who did it and from what, what can be
// done to it, and its log grouped by step. Pure.

export interface StepRow {
  name: StepName;
  label: string;
  view: StatusView;
  /** How long it ran or has been running; absent for a step that did not start. */
  took?: string;
  detail?: string;
}

export function stepRows(steps: readonly Step[], now: number): StepRow[] {
  return steps.map((s) => ({
    name: s.name,
    label: phaseLabel(s.name),
    view: stepStatus(s.status),
    ...(s.started_at ? { took: duration(s.started_at, s.finished_at, now) } : {}),
    ...(s.detail ? { detail: s.detail } : {}),
  }));
}

/** The sentence that says what a pending deployment waits for, and what ends the wait. Absent for any other status. */
export function pendingExplanation(d: Pick<DeploymentSummary, "status" | "waiting_for" | "env">): string | undefined {
  if (d.status !== "pending") return undefined;
  if (d.waiting_for === "approval") return `Waiting for approval: ${d.env} has a manual gate. It goes out when somebody approves it, and is cancelled if somebody rejects it.`;
  if (d.waiting_for === "slot") return "Waiting for a slot: another deployment of this service in this environment is running. It starts when that one ends.";
  return "Not started yet.";
}

export interface DeploymentFacts {
  view: StatusView;
  version: string;
  previousVersion?: string;
  servingVersion?: string;
  trigger: string;
  actor?: string;
  /** The commit, shortened, and its branch. */
  commit?: { short: string; sha: string; branch?: string };
  changeId?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  took?: string;
  error?: string;
  approval?: { requestedAt: string; decidedAt?: string; decidedBy?: string; decision?: string; needed: number; votes: { by: string; at: string }[]; selfApproval: boolean };
}

export function deploymentFacts(d: Deployment, now: number): DeploymentFacts {
  return {
    view: deploymentStatus(d.status, { waitingFor: d.waiting_for, trigger: d.trigger, version: d.version }),
    version: d.version,
    ...(d.previous_version ? { previousVersion: d.previous_version } : {}),
    ...(d.serving_version ? { servingVersion: d.serving_version } : {}),
    trigger: triggerLabel(d.trigger),
    ...(d.actor ? { actor: d.actor } : {}),
    ...(d.commit_sha ? { commit: { short: d.commit_sha.slice(0, 7), sha: d.commit_sha, ...(d.branch ? { branch: d.branch } : {}) } } : {}),
    ...(d.change_id ? { changeId: d.change_id } : {}),
    createdAt: d.created_at,
    ...(d.started_at ? { startedAt: d.started_at } : {}),
    ...(d.finished_at ? { finishedAt: d.finished_at } : {}),
    ...(d.started_at ? { took: duration(d.started_at, d.finished_at, now) } : {}),
    ...(d.error ? { error: d.error } : {}),
    ...(d.approval ? { approval: { requestedAt: d.approval.requested_at, ...(d.approval.decided_at ? { decidedAt: d.approval.decided_at } : {}), ...(d.approval.decided_by ? { decidedBy: d.approval.decided_by } : {}), ...(d.approval.decision ? { decision: d.approval.decision } : {}), needed: neededOf(d.approval), votes: votesOf(d.approval), selfApproval: d.approval.self_approval !== false } } : {}),
  };
}

/** When it ran: the start (the creation when it never started), and how long it took once over. */
export function whenFact(f: DeploymentFacts): { at: string; took?: string } {
  return { at: f.startedAt ?? f.createdAt, ...(f.finishedAt && f.took ? { took: f.took } : {}) };
}

/** The creation time, only when it says something the start does not: the deployment waited more than a second to begin. */
export function waitedSince(f: DeploymentFacts): string | undefined {
  return f.startedAt && Date.parse(f.startedAt) - Date.parse(f.createdAt) > 1000 ? f.createdAt : undefined;
}

/** The version serving afterwards, only when it is neither the deployed one nor the one it replaced: those are already said. */
export function servingAfter(f: DeploymentFacts): string | undefined {
  return f.servingVersion && f.servingVersion !== f.version && f.servingVersion !== f.previousVersion ? f.servingVersion : undefined;
}

/** How the page orders itself: by what the reader needs first. */
export type DeploymentLayout = "over-bad" | "over-good" | "deciding" | "live";

export function deploymentLayout(d: Pick<Deployment, "status" | "waiting_for" | "approval">): DeploymentLayout {
  if (d.status === "succeeded") return "over-good";
  if (d.status === "pending" && d.waiting_for === "approval" && d.approval !== undefined && !d.approval.decision) return "deciding";
  if (d.status === "pending" || d.status === "running") return "live";
  return "over-bad";
}

export type DeploymentActionId = "cancel" | "approve" | "reject" | "retry" | "rollback" | "promote";

export interface DeploymentAction {
  id: DeploymentActionId;
  label: string;
  enabled: boolean;
  note?: string;
}

const FINISHED = new Set<Deployment["status"]>(["succeeded", "failed", "rolled_back", "rollback_failed", "cancelled", "blocked"]);

/**
 * What can be done to a deployment. Rolling back and promoting are of the service, not of one attempt: they are offered on the
 * deployment that is the service's latest, the one whose version they speak about. `me` is who is signed in, as the agent
 * names them.
 */
export function deploymentActions(d: Deployment, ctx: { canDeploy: boolean; me: string; latest: boolean; previousVersion?: string; otherEnvironments: readonly string[] }): DeploymentAction[] {
  const live = d.status === "pending" || d.status === "running";
  const deciding = d.status === "pending" && d.waiting_for === "approval" && d.approval !== undefined && !d.approval.decision;
  const no = (note: string) => ({ enabled: false, note });
  const list: DeploymentAction[] = [];
  if (live) list.push({ id: "cancel", label: "Cancel", enabled: true });
  if (deciding) {
    const refusal = approvalRefusal(d, ctx.me);
    const left = d.approval ? neededOf(d.approval) - votesOf(d.approval).length - 1 : 0;
    list.push({ id: "approve", label: "Approve", ...(refusal !== null ? no(refusal) : { enabled: true, ...(left > 0 ? { note: `It starts once ${left === 1 ? "one more person has" : `${left} more people have`} approved it.` } : {}) }) });
    list.push({ id: "reject", label: "Reject", enabled: true });
  }
  if (FINISHED.has(d.status)) list.push({ id: "retry", label: "Retry", enabled: true, note: `Deploys ${d.version} again as a new deployment.` });
  if (d.status === "succeeded") {
    list.push({ id: "rollback", label: "Roll back", ...(!ctx.latest ? no("A later deployment replaced this one: roll back from that one.") : ctx.previousVersion ? { enabled: true } : no("There is no earlier version to go back to.")) });
    list.push({ id: "promote", label: "Promote", ...(!ctx.latest ? no("A later deployment replaced this one: promote from that one.") : ctx.otherEnvironments.length === 0 ? no("This service has no other environment.") : { enabled: true }) });
  }
  return ctx.canDeploy ? list : list.map((a) => ({ ...a, enabled: false, note: READ_ONLY_REASON }));
}

// --- The log -------------------------------------------------------------------------------------------------------------------

export interface LogSection {
  /** Absent for the lines written outside any step. */
  step?: StepName;
  label: string;
  lines: Event[];
}

/**
 * The lines of a deployment's log in sections, one per run of lines of the same step, in the order they were written. Lines
 * outside any step are the deployment's own: before its first step (it was created, it waited), or after one (how it ended).
 */
export function sectionsOf(events: readonly Event[]): LogSection[] {
  const out: LogSection[] = [];
  for (const e of events) {
    const last = out[out.length - 1];
    if (last && last.step === e.step) last.lines.push(e);
    else out.push({ step: e.step, label: e.step ? phaseLabel(e.step) : out.length === 0 ? "Before the first step" : "Outcome", lines: [e] });
  }
  return out;
}

/**
 * Adds the lines of a frame that arrived to the ones held: a line whose number is already there is dropped (a reconnection
 * replays the log from where the browser said), and the result stays in order.
 */
export function mergeEvents(held: readonly Event[], incoming: readonly Event[]): Event[] {
  const have = new Set(held.map((e) => e.seq));
  const fresh = incoming.filter((e) => !have.has(e.seq));
  return fresh.length === 0 ? [...held] : [...held, ...fresh].sort((a, b) => a.seq - b.seq);
}
