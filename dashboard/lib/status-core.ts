import { versionOf } from "@/lib/image-ref-core";
import type { DeploymentStatus, RolloutSlotState, RolloutStatus, ServiceState, StepStatus } from "@/contract/types";

// The one status vocabulary: every state the dashboard shows as a badge or a dot has exactly one tone and one label here,
// in one table per domain. Components never write a {tone, label} of their own; they look a state up (or use the badge
// built on the table). Where two domains share a word ("Starting", "Running", "Failed") they share its tone.

/** The tone of a status: success (fine), warning (look at it), danger (broken), info (in motion or neutral news), muted (nothing to say). */
export type Tone = "success" | "warning" | "danger" | "info" | "muted";

/** What a status looks like on screen: one tone, one label, and whether it is still in motion. */
export interface StatusView {
  tone: Tone;
  label: string;
  /** In progress: the indicator pulses. */
  live?: boolean;
}

const unknown = (label: string): StatusView => ({ tone: "muted", label });
const capitalised = (s: string): string => (s === "" ? s : s[0].toUpperCase() + s.slice(1));

/** The state the agent computes for a service or an environment (spec §8): one word, never told by its colour alone. */
export const SERVICE_STATES: Record<ServiceState, StatusView> = {
  live: { tone: "success", label: "Live" },
  down: { tone: "danger", label: "Down" },
  degraded: { tone: "warning", label: "Degraded" },
  /** Stopped on purpose (`enabled: false`, or the stop action): not an outage, so muted, never Down. */
  stopped: { tone: "muted", label: "Stopped" },
  /** Cannot run: a connection or a secret it needs is missing, a deployment waits for a decision. */
  blocked: { tone: "warning", label: "Blocked" },
  /** Runs, but a secret or a connection changed since it started: it must be deployed again. */
  stale: { tone: "warning", label: "Needs a redeploy" },
  unknown: { tone: "muted", label: "Unknown" },
};

/** A deployment as the agent records it. A `pending` one says what it waits for: see `deploymentStatus`. */
export const DEPLOYMENTS: Record<DeploymentStatus, StatusView> = {
  pending: { tone: "muted", label: "Pending", live: true },
  running: { tone: "info", label: "Deploying", live: true },
  succeeded: { tone: "success", label: "Succeeded" },
  failed: { tone: "danger", label: "Failed" },
  rolled_back: { tone: "warning", label: "Deploy rolled back" },
  rollback_failed: { tone: "danger", label: "Rollback failed" },
  cancelled: { tone: "muted", label: "Cancelled" },
  blocked: { tone: "warning", label: "Blocked" },
};

/** What a pending deployment waits for: a person's approval, or a free build slot. */
export const WAITING: Record<"approval" | "slot", StatusView> = {
  approval: { tone: "warning", label: "Awaiting approval" },
  slot: { tone: "muted", label: "Queued", live: true },
};

/** A deployment that was a roll back and worked: what happened is the roll back, not "Succeeded". */
const ROLLED_BACK: StatusView = { tone: "success", label: "Rolled back" };

/** The steps of a deployment (source, build, activate, verify...): what each one reads as. */
export const STEPS: Record<StepStatus, StatusView> = {
  pending: { tone: "muted", label: "Not started" },
  running: { tone: "info", label: "In progress", live: true },
  done: { tone: "success", label: "Succeeded" },
  failed: { tone: "danger", label: "Failed" },
  skipped: { tone: "muted", label: "Skipped" },
};

/** A container of a roll out: the one that served, the new one. */
export const ROLLOUT_SLOTS: Record<RolloutSlotState, StatusView> = {
  pending: { tone: "muted", label: "Not started" },
  starting: { tone: "info", label: "Starting", live: true },
  healthy: { tone: "success", label: "Healthy" },
  serving: { tone: "success", label: "Serving" },
  draining: { tone: "info", label: "Draining", live: true },
  /** Running without visitors, kept so that the traffic can go back to it. */
  standby: { tone: "muted", label: "Standby" },
  stopped: { tone: "muted", label: "Stopped" },
  failed: { tone: "danger", label: "Failed" },
};

/** A check, a canary step or the soak of a roll out. */
export const ROLLOUT_PARTS: Record<RolloutStatus, StatusView> = {
  pending: { tone: "muted", label: "Not started" },
  running: { tone: "info", label: "In progress", live: true },
  passed: { tone: "success", label: "Passed" },
  failed: { tone: "danger", label: "Failed" },
};

/** A drain that ran its time: nothing was judged, so it is done rather than passed. */
export const DRAINED: StatusView = { tone: "success", label: "Done" };

/** A part of a roll out the record left under way while the deployment is over: the agent stopped before it ended. */
export const INTERRUPTED: StatusView = { tone: "muted", label: "Interrupted" };

/** One run of a job (or of a backup, a restore). */
export const JOB_RUNS: Record<string, StatusView> = {
  running: { tone: "info", label: "Running now", live: true },
  succeeded: { tone: "success", label: "Succeeded" },
  failed: { tone: "danger", label: "Failed" },
  skipped: { tone: "muted", label: "Skipped" },
  missed: { tone: "warning", label: "Missed" },
};

/** Where a database's backups stand. */
export const BACKUP_STATES = {
  failed: { tone: "danger", label: "Last backup failed" },
  overdue: { tone: "warning", label: "Overdue" },
  "never-scheduled": { tone: "warning", label: "No backup and none scheduled" },
  "not-configured": { tone: "warning", label: "No backup configured" },
  paused: { tone: "muted", label: "Backups paused" },
  "first-pending": { tone: "info", label: "First backup scheduled" },
  running: { tone: "info", label: "Backing up now", live: true },
  ok: { tone: "success", label: "Backed up" },
} as const satisfies Record<string, StatusView>;

/** What a webhook delivery did to a service. */
export const DELIVERY_OUTCOMES = {
  pending: { tone: "info", label: "In progress", live: true },
  unknown: { tone: "warning", label: "Unknown" },
  deployed: { tone: "success", label: "Deployed" },
  skipped: { tone: "muted", label: "Skipped" },
  failed: { tone: "danger", label: "Failed" },
} as const satisfies Record<string, StatusView>;

/** How a notification's delivery ended. */
export const NOTIFICATIONS = {
  delivered: { tone: "success", label: "Delivered" },
  partial: { tone: "warning", label: "Partly delivered" },
  failed: { tone: "danger", label: "Not delivered" },
  dropped: { tone: "warning", label: "Dropped" },
  no_channel: { tone: "muted", label: "No channel" },
  suppressed: { tone: "muted", label: "Suppressed" },
} as const satisfies Record<string, StatusView>;

/** What a server holds of a connection, against what the dashboard should have given it (their fingerprints). */
export const CONNECTION_STATES = {
  current: { tone: "success", label: "Up to date" },
  outdated: { tone: "warning", label: "Outdated" },
  absent: { tone: "muted", label: "Absent" },
} as const satisfies Record<string, StatusView>;

/** One of a domain's checks (DNS, proxy, HTTPS). */
export const DOMAIN_CHECKS = {
  ok: { tone: "success", label: "OK" },
  pending: { tone: "warning", label: "Waiting", live: true },
  failed: { tone: "danger", label: "Failed" },
  skipped: { tone: "muted", label: "Skipped" },
} as const satisfies Record<string, StatusView>;

/** How bad a known vulnerability is. */
export const SEVERITIES = {
  critical: { tone: "danger", label: "Critical" },
  high: { tone: "warning", label: "High" },
  medium: { tone: "info", label: "Medium" },
  low: { tone: "muted", label: "Low" },
  unknown: { tone: "muted", label: "Not rated" },
} as const satisfies Record<string, StatusView>;

/** Where the scan of an image stands, and what its result asks for. */
export const IMAGE_SCANS = {
  waiting: { tone: "info", label: "Waiting for its scan", live: true },
  failed: { tone: "warning", label: "Scan failed" },
  update: { tone: "warning", label: "Update it" },
  unfixed: { tone: "info", label: "No fix yet" },
  accepted: { tone: "success", label: "Accepted" },
  ok: { tone: "success", label: "Nothing critical" },
} as const satisfies Record<string, StatusView>;

/** What the registry of an image offers. */
export const IMAGE_UPDATES = {
  newer: { tone: "warning", label: "Newer version" },
  rebuilt: { tone: "warning", label: "New build" },
  major: { tone: "info", label: "Next major version" },
  failed: { tone: "warning", label: "Not checked" },
  // Of an image listed only because a service takes its updates by itself.
  current: { tone: "muted", label: "Up to date" },
  unknown: { tone: "muted", label: "Not checked" },
} as const satisfies Record<string, StatusView>;

/** What an action's outcome reads as in the activity feed when it has no state of its own. */
export const ACTION_OUTCOMES = {
  done: { tone: "muted", label: "Done" },
  failed: { tone: "danger", label: "Failed" },
} as const satisfies Record<string, StatusView>;

/** A container by the state Docker reports, for the observed containers (a running one is told apart by its health in `containerStatus`). */
export const CONTAINER_STATES: Record<string, StatusView> = {
  created: { tone: "muted", label: "Created" },
  running: { tone: "success", label: "Running" },
  paused: { tone: "muted", label: "Paused" },
  restarting: { tone: "danger", label: "Restarting" },
  removing: { tone: "muted", label: "Removing" },
  exited: { tone: "danger", label: "Stopped" },
  dead: { tone: "danger", label: "Dead" },
};

/** A server: reachable with nothing to look at is Online; with something, the attention model's verdict; otherwise Offline (a machine that connects out) or Unreachable. */
export const SERVER_STATES = {
  online: { tone: "success", label: "Online" },
  offline: { tone: "muted", label: "Offline" },
  unreachable: { tone: "danger", label: "Unreachable" },
  loading: { tone: "muted", label: "Connecting" },
} as const satisfies Record<string, StatusView>;

/** A proxy's routes against its configuration, and a route to a service against one to a site. */
export const PROXY_STATES = {
  inSync: { tone: "success", label: "In sync" },
  drift: { tone: "warning", label: "Out of sync" },
  routeRunning: { tone: "success", label: "Running" },
  routeDown: { tone: "danger", label: "Not running" },
  routeClosed: { tone: "danger", label: "Closed" },
} as const satisfies Record<string, StatusView>;

/** A capability of the platform: implemented, or reserved for later. A reserved one is shown, never hidden, and never offered as active. */
export const CAPABILITY_STATES = {
  I: { tone: "success", label: "Available" },
  R: { tone: "muted", label: "Planned" },
} as const satisfies Record<string, StatusView>;

/** A check of the readiness checklist: whether something can be trusted, not only whether it runs. */
export const READINESS = {
  ok: { tone: "success", label: "Passing" },
  warning: { tone: "warning", label: "Needs a look" },
  critical: { tone: "danger", label: "Failing" },
  todo: { tone: "info", label: "To do" },
  na: { tone: "muted", label: "Not applicable" },
} as const satisfies Record<string, StatusView>;

/** The machine's shared PostgreSQL, when there is no container to read a state from. */
export const POSTGRES_STATES = {
  notCreated: { tone: "muted", label: "Not created yet" },
} as const satisfies Record<string, StatusView>;

export const serviceStatus = (state: ServiceState): StatusView => SERVICE_STATES[state];

/**
 * A deployment's status, the same everywhere. A pending one says what it waits for (`waitingFor`); with its trigger, a roll
 * back that succeeded reads "Rolled back to <version>" (plain "Rolled back" where the version is not known), so it never
 * collides with `rolled_back`, the agent's automatic return to the previous version after a failed deploy ("Deploy rolled back").
 * `version` is what the deployment put in service.
 */
export function deploymentStatus(status: string, opts: { waitingFor?: string; trigger?: string; version?: string } = {}): StatusView {
  if (status === "pending" && (opts.waitingFor === "approval" || opts.waitingFor === "slot")) return WAITING[opts.waitingFor];
  if (status === "succeeded" && opts.trigger === "rollback") return opts.version ? { tone: ROLLED_BACK.tone, label: `${ROLLED_BACK.label} to ${/[/:@]/.test(opts.version) ? versionOf(opts.version) : opts.version}` } : ROLLED_BACK;
  return (DEPLOYMENTS as Record<string, StatusView>)[status] ?? unknown(capitalised(status));
}

export const stepStatus = (status: string): StatusView => (STEPS as Record<string, StatusView>)[status] ?? unknown(capitalised(status));
export const jobRunStatus = (status: string): StatusView => JOB_RUNS[status] ?? unknown(capitalised(status));

/** An activity event carries its status as plain fields; this is the view of them. */
export const eventStatus = (e: { tone: Tone; status: string; live?: boolean }): StatusView => ({ tone: e.tone, label: e.status, ...(e.live ? { live: true } : {}) });

/** A container: Docker's state (every word capitalised, never raw), and for a running one its health check. */
export function containerStatus(state: string, health?: string): StatusView {
  if (state !== "running") return CONTAINER_STATES[state] ?? unknown(capitalised(state));
  if (health === "unhealthy") return { tone: "danger", label: "Unhealthy" };
  if (health === "starting") return { tone: "info", label: "Starting", live: true };
  if (health === "healthy") return { tone: "success", label: "Healthy" };
  return CONTAINER_STATES.running;
}

/** Whether the agent answered the last time it was asked. */
export type Reach = "loading" | "up" | "down";

/** What the attention model says of one server (`count` items, worst `tone`, sentence `label`). */
export interface ServerAttention {
  tone: Tone;
  label: string;
  count: number;
}

/**
 * The status of a server, the same in every place that shows one (Home, the servers list, the server's header, the
 * sidebar): "Online" only when it answers and nothing needs attention, else the attention verdict. A server that has not
 * answered yet is Connecting; one that does not answer is Offline when it is a machine that connects out (not an incident)
 * and Unreachable otherwise.
 */
export function serverStatus(s: { reach: Reach; machine?: boolean; attention?: ServerAttention }): StatusView {
  if (s.reach === "loading") return SERVER_STATES.loading;
  if (s.reach === "down") return s.machine ? SERVER_STATES.offline : SERVER_STATES.unreachable;
  const a = s.attention;
  if (a === undefined || a.count === 0) return SERVER_STATES.online;
  return { tone: a.tone, label: a.label };
}
