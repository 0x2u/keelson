import type { Deployment, RolloutCheck, RolloutEvent, RolloutPeriod, RolloutSlot, RolloutStatus, RolloutTrafficTarget } from "@/contract/types";
import { duration } from "@/lib/format";
import { DRAINED, INTERRUPTED, ROLLOUT_PARTS, ROLLOUT_SLOTS, type StatusView, type Tone } from "@/lib/status-core";

// The roll out of a container deployment as the agent recorded it (Deployment.rollout): the two containers side by side,
// where the visitors go, the new container's health checks, the timed parts (canary steps, drain, soak) and what happened
// when. Everything here comes from that record; a deployment without one shows nothing of it. Pure.

export interface SlotView {
  key: "previous" | "new";
  title: string;
  container: string;
  version: string;
  port?: number;
  /** How many containers the version runs, when several: `container` is the first. */
  replicas?: number;
  view: StatusView;
  /** The share of the visitors it gets, 0 to 100. */
  share: number;
}

export interface CheckView {
  name: string;
  view: StatusView;
  attempts: number;
  last?: string;
}

export interface HealthView {
  view: StatusView;
  passed: number;
  needed: number;
  timeoutSeconds: number;
  checks: CheckView[];
}

export interface PhaseView {
  key: string;
  label: string;
  view: StatusView;
  durationSeconds: number;
  startedAt?: string;
  finishedAt?: string;
  /** True while it runs in a deployment under way: its bar moves with the clock. */
  live: boolean;
  /** Rounds that passed, or why it failed. */
  note?: string;
  checks: CheckView[];
}

export interface TimelineEntry {
  at: string;
  /** Time since the first transition: "+12 s". */
  offset: string;
  label: string;
  tone: Tone;
  detail?: string;
}

export interface RolloutView {
  strategy: string;
  traffic: { to: RolloutTrafficTarget; percent: number; label: string };
  slots: SlotView[];
  health?: HealthView;
  phases: PhaseView[];
  timeline: TimelineEntry[];
  /** How it ended, once the deployment is over. */
  outcome?: { label: string; tone: Tone };
  live: boolean;
}

const EVENTS: Record<RolloutEvent, { label: string; tone: Tone }> = {
  new_started: { label: "New container started", tone: "info" },
  new_healthy: { label: "New container healthy", tone: "success" },
  new_failed: { label: "New version failed", tone: "danger" },
  new_removed: { label: "New container removed", tone: "muted" },
  traffic_split: { label: "Canary", tone: "info" },
  traffic_new: { label: "Traffic switched to the new version", tone: "success" },
  traffic_previous: { label: "Traffic back on the previous version", tone: "warning" },
  traffic_none: { label: "Nothing serves until the new container is up", tone: "warning" },
  drain_started: { label: "Previous container draining", tone: "info" },
  drain_ended: { label: "Drain over", tone: "muted" },
  soak_started: { label: "Soak started", tone: "info" },
  soak_passed: { label: "Soak passed", tone: "success" },
  soak_failed: { label: "Soak failed", tone: "danger" },
  previous_stopped: { label: "Previous container stopped", tone: "muted" },
  rollback_failed: { label: "Could not go back to the previous version", tone: "danger" },
};

/** What a part reads as: a part left running by a deployment that is over was interrupted, and nothing moves once it is over. */
function partView(status: RolloutStatus, live: boolean): StatusView {
  if (status === "running" && !live) return INTERRUPTED;
  const view = ROLLOUT_PARTS[status];
  return live ? view : { tone: view.tone, label: view.label };
}

function checkViews(checks: readonly RolloutCheck[], live: boolean): CheckView[] {
  return checks.map((c) => ({ name: c.name, view: partView(c.status, live), attempts: c.attempts, ...(c.last ? { last: c.last } : {}) }));
}

function slotView(key: SlotView["key"], s: RolloutSlot, share: number, live: boolean): SlotView {
  const view = ROLLOUT_SLOTS[s.state];
  return {
    key,
    title: key === "previous" ? "Previous" : "New",
    container: s.container,
    version: s.version,
    ...(s.host_port ? { port: s.host_port } : {}),
    ...(s.replicas ? { replicas: s.replicas } : {}),
    view: live ? view : { tone: view.tone, label: view.label },
    share,
  };
}

function trafficLabel(to: RolloutTrafficTarget, percent: number, routed: boolean): string {
  if (!routed) {
    if (to === "new") return "The new container is the service's";
    if (to === "previous") return "The previous container is the service's";
    return "No container runs the service";
  }
  if (to === "new") return "All visitors on the new version";
  if (to === "previous") return "All visitors on the previous version";
  if (to === "split") return `Canary: ${percent}% of the visitors on the new version, ${100 - percent}% on the previous one`;
  return "No container serves the visitors";
}

function period(key: string, label: string, p: RolloutPeriod, view: StatusView, live: boolean, extra: Pick<PhaseView, "note" | "checks">): PhaseView {
  return {
    key,
    label,
    view,
    durationSeconds: p.duration_seconds,
    ...(p.started_at ? { startedAt: p.started_at } : {}),
    ...(p.finished_at ? { finishedAt: p.finished_at } : {}),
    live: live && p.status === "running",
    ...extra,
  };
}

/** How far a timed part is: seconds elapsed (up to its duration) and the fraction done, at `now` while it runs. */
export function phaseProgress(p: Pick<PhaseView, "startedAt" | "finishedAt" | "durationSeconds">, now: number): { elapsed: number; fraction: number } {
  if (!p.startedAt) return { elapsed: 0, fraction: 0 };
  const end = p.finishedAt ? Date.parse(p.finishedAt) : now;
  const elapsed = Math.max(0, Math.min((end - Date.parse(p.startedAt)) / 1000, p.durationSeconds));
  // A part that ended early (a failure) keeps where it was; one that ran its time is full.
  return { elapsed, fraction: p.durationSeconds > 0 ? elapsed / p.durationSeconds : p.finishedAt ? 1 : 0 };
}

/** "12 s", "1 min 30 s", "0.5 s" for a duration the file sets. */
export function seconds(s: number): string {
  if (s < 1) return `${Math.round(s * 10) / 10} s`;
  const r = Math.round(s);
  return r < 60 ? `${r} s` : `${Math.floor(r / 60)} min${r % 60 ? ` ${r % 60} s` : ""}`;
}

/** The roll out of a deployment, undefined when the agent recorded none. */
export function rolloutView(d: Pick<Deployment, "rollout" | "status">): RolloutView | undefined {
  const ro = d.rollout;
  if (!ro) return undefined;
  const live = d.status === "pending" || d.status === "running";
  const { to, percent } = ro.traffic;
  const newShare = to === "new" ? 100 : to === "split" ? percent : 0;
  const previousShare = to === "previous" ? 100 : to === "split" ? 100 - percent : 0;

  const phases: PhaseView[] = ro.canary.map((w, i) =>
    period(`canary-${i}`, `Canary ${w.percent}%`, w, partView(w.status, live), live, { checks: checkViews(w.checks, live), ...watchNote(w.rounds, w.error) }),
  );
  if (ro.drain) phases.push(period("drain", "Drain", ro.drain, ro.drain.status === "passed" ? DRAINED : partView(ro.drain.status, live), live, { checks: [] }));
  if (ro.soak) phases.push(period("soak", "Soak", ro.soak, partView(ro.soak.status, live), live, { checks: checkViews(ro.soak.checks, live), ...watchNote(ro.soak.rounds, ro.soak.error) }));

  const first = ro.transitions[0]?.at;
  const timeline = ro.transitions.map((t) => {
    const e = EVENTS[t.event];
    const label = t.event === "traffic_split" ? `Canary: ${t.percent ?? 0}% of the visitors on the new version` : t.event === "traffic_new" && !ro.routed ? "The new container took over" : e.label;
    return { at: t.at, offset: `+${duration(first, t.at)}`, label, tone: e.tone, ...(t.detail ? { detail: t.detail } : {}) };
  });

  const health = ro.health && {
    view: partView(ro.health.status, live),
    passed: ro.health.checks.filter((c) => c.status === "passed").length,
    needed: ro.health.checks.length,
    timeoutSeconds: ro.health.timeout_seconds,
    checks: checkViews(ro.health.checks, live),
  };

  return {
    strategy: ro.strategy === "switch" ? "Blue/green" : ro.order === "stop_first" ? "Replace, stop first" : "Replace, start first",
    traffic: { to, percent, label: trafficLabel(to, percent, ro.routed) },
    slots: [...(ro.previous ? [slotView("previous", ro.previous, previousShare, live)] : []), slotView("new", ro.new, newShare, live)],
    ...(health ? { health } : {}),
    phases,
    timeline,
    ...(live ? {} : { outcome: outcomeOf(to, ro.new.state, ro.previous !== undefined) }),
    live,
  };
}

function watchNote(rounds: number, error?: string): Pick<PhaseView, "note"> {
  if (error) return { note: error };
  return rounds > 0 ? { note: `${rounds} ${rounds === 1 ? "round" : "rounds"} of checks passed` } : {};
}

/** Where the roll out left the service, from the record alone. */
function outcomeOf(to: RolloutTrafficTarget, newState: RolloutSlot["state"], hadPrevious: boolean): { label: string; tone: Tone } {
  if (to === "previous") return { label: "The previous version serves again", tone: "warning" };
  if (to === "none") return { label: "Nothing serves the service", tone: "danger" };
  if (newState === "failed") return { label: hadPrevious ? "The new version failed and still gets the traffic" : "The new version failed and stays: nothing served before it", tone: "danger" };
  if (to === "split") return { label: "The canary did not finish", tone: "warning" };
  return { label: "The new version serves", tone: "success" };
}
