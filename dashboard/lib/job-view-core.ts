import type { JobAction, JobRun, Ref, ServiceView } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { runAnchor } from "@/lib/run-core";
import type { StatusView } from "@/lib/status-core";
import type { OutcomeToast } from "@/lib/toast-core";

// The jobs of a server as its pages list them: the services of kind job, with when they next run and how the last run went.
// Pure: the pages lay it out. A job is one service of one environment, so it is named by its whole reference, and that is
// what the address of its page carries (one escaped segment, as the agent's own `{ref}`).

const enc = encodeURIComponent;

/** The jobs of one server. */
export const jobsHref = (serverId: string): string => `/servers/${enc(serverId)}/jobs`;

/** One job's page, or one of its runs (the toast's link): `?run=` marks it and the anchor scrolls to it. */
export function jobHref(serverId: string, ref: Ref, runId?: string): string {
  const page = `${jobsHref(serverId)}/${enc(refKey(ref))}`;
  return runId ? `${page}?run=${enc(runId)}#${runAnchor(runId)}` : page;
}

const ACTIONS: Record<JobAction, string> = {
  run: "Command in a container",
  host: "Command on the host",
  http: "HTTP request",
  backup: "Database backup",
};

export const jobActionLabel = (action: JobAction, built = false): string => (built ? "The project's code" : ACTIONS[action]);

/** Whether the service is a job that runs the project's code, which its deployments build. */
export const isBuiltJob = (s: Pick<ServiceView, "kind" | "plan">): boolean => s.kind === "job" && s.plan?.build !== undefined;

/** What the job is doing or has done, worst first: the order of the list. */
export type JobState = "unbuilt" | "failed" | "missed" | "running" | "never" | "ok" | "on-demand" | "paused" | "disabled";

const ORDER: Record<JobState, number> = { failed: 0, missed: 1, unbuilt: 2, running: 3, never: 4, ok: 5, "on-demand": 6, paused: 7, disabled: 8 };

export interface JobRow {
  ref: Ref;
  service: ServiceView;
  schedule?: string;
  timezone?: string;
  action: JobAction;
  /** It runs the project's code: it is deployed, then run. */
  built: boolean;
  paused: boolean;
  nextRun?: string;
  lastRun?: JobRun;
  state: JobState;
}

/** Where a job stands. A job that was switched off in its file, or paused, says so before anything about its runs. */
export function jobState(svc: ServiceView): JobState {
  const job = svc.job;
  if (!svc.enabled) return "disabled";
  if (isBuiltJob(svc) && svc.version === undefined) return "unbuilt";
  if (!job) return "never";
  if (job.paused) return "paused";
  const last = job.last_run;
  if (last?.status === "running") return "running";
  if (last?.status === "failed") return "failed";
  if (last?.status === "missed") return "missed";
  if (!last) return job.schedule ? "never" : "on-demand";
  return "ok";
}

/** The rows of a server's jobs, the ones that need a look first, then by project, service and environment. */
export function jobRows(projects: readonly { services: readonly ServiceView[] }[]): JobRow[] {
  const rows: JobRow[] = [];
  for (const p of projects) {
    for (const svc of p.services) {
      if (svc.kind !== "job") continue;
      rows.push({
        ref: { project: svc.project, service: svc.service, env: svc.env },
        service: svc,
        ...(svc.job?.schedule ? { schedule: svc.job.schedule } : {}),
        ...(svc.job?.timezone ? { timezone: svc.job.timezone } : {}),
        action: svc.job?.action ?? "run",
        built: isBuiltJob(svc),
        paused: svc.job?.paused ?? false,
        ...(svc.job?.next_run ? { nextRun: svc.job.next_run } : {}),
        ...(svc.job?.last_run ? { lastRun: svc.job.last_run } : {}),
        state: jobState(svc),
      });
    }
  }
  return rows.sort((a, b) => ORDER[a.state] - ORDER[b.state] || refKey(a.ref).localeCompare(refKey(b.ref)));
}

/** The job of a reference among a server's projects, or undefined. */
export function findJob(projects: readonly { services: readonly ServiceView[] }[], ref: Ref): JobRow | undefined {
  return jobRows(projects).find((r) => refKey(r.ref) === refKey(ref));
}

/** The reason "Run now" is not offered, or null when it is. The agent still has the last word (a run already going is refused as busy). */
export function runNowBlocked(row: Pick<JobRow, "state" | "service">): string | null {
  if (row.state === "disabled") return "This job is switched off in its project's file.";
  if (row.state === "unbuilt") return "Its code is not built yet: deploy it first.";
  if (row.state === "running") return "A run is already going.";
  return null;
}

/** What the page says over the first run: why a list of runs is empty. */
export function noRunsText(row: Pick<JobRow, "state" | "schedule">): string {
  if (row.state === "paused") return "This job is paused, so it will not run on its schedule.";
  if (row.state === "disabled") return "This job is switched off in its project's file.";
  if (row.state === "unbuilt") return "Its code is not built yet: deploy it, then it can run.";
  return row.schedule ? "The first run happens at the next scheduled time." : "This job has no schedule: it only runs when you start it.";
}

/** The toast that answers Run now: it stays until dismissed and opens the run's output. */
export function runToast(serverId: string, ref: Ref, runId: string): OutcomeToast {
  return { title: "Run started", description: refKey(ref), action: { label: "View output", href: jobHref(serverId, ref, runId) }, duration: Number.POSITIVE_INFINITY };
}

/** How each state of a job looks: its badge. The last run's own outcome is `JobBadge`'s. */
export const JOB_STATES: Record<JobState, StatusView> = {
  failed: { tone: "danger", label: "Last run failed" },
  missed: { tone: "warning", label: "Run missed" },
  unbuilt: { tone: "warning", label: "Not built yet" },
  running: { tone: "info", label: "Running", live: true },
  never: { tone: "muted", label: "Not run yet" },
  ok: { tone: "success", label: "Last run succeeded" },
  "on-demand": { tone: "muted", label: "Runs on demand" },
  paused: { tone: "muted", label: "Paused" },
  disabled: { tone: "muted", label: "Switched off" },
};
