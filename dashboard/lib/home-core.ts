import { servicesOf, type ServerSnapshot } from "@/lib/fleet-cache-core";
import { deploymentHref, serviceHref } from "@/lib/nav-core";

// What the home page derives from the fleet that no other page does: the last day's events. Pure, so the page stays a layout.

export type HomeServer = Pick<ServerSnapshot, "server" | "reach" | "projects" | "deployments">;

export interface RecentEvent {
  id: string;
  kind: "deployment" | "job";
  server: { id: string; name: string };
  subject: string;
  /** A deployment status or a job run status. */
  status: string;
  /** What a pending deployment waits for. */
  waitingFor?: string;
  /** What started the deployment (`status` and it tell a roll back from a deploy); absent for a job run. */
  trigger?: string;
  /** The version the deployment put in service; absent for a job run. */
  version?: string;
  /** The error or failure detail when there is one. */
  detail?: string;
  at: string;
  href: string;
}

export const RECENT_WINDOW_MS = 24 * 3600_000;

const nameOf = (r: { project: string; service: string; env: string }): string => `${r.project}/${r.service}${r.env === "production" ? "" : `@${r.env}`}`;

/** Deployments of the last 24 h and failed job runs of the last 24 h, newest first, at most `limit`. A server that does not answer adds nothing: what it last said is not news. */
export function recentEvents(servers: readonly HomeServer[], now: number, limit = 8): RecentEvent[] {
  const since = now - RECENT_WINDOW_MS;
  const events: RecentEvent[] = [];
  for (const s of servers) {
    if (s.reach !== "up") continue;
    for (const d of s.deployments) {
      if (Date.parse(d.created_at) < since) continue;
      events.push({
        id: `${s.server.id}:d:${d.id}`,
        kind: "deployment",
        server: s.server,
        subject: nameOf(d),
        status: d.status,
        ...(d.waiting_for ? { waitingFor: d.waiting_for } : {}),
        trigger: d.trigger,
        version: d.version,
        ...(d.error ? { detail: d.error } : {}),
        at: d.created_at,
        href: deploymentHref(d.id),
      });
    }
    for (const svc of servicesOf(s)) {
      const run = svc.job?.last_run;
      if (!run || run.status !== "failed" || Date.parse(run.started_at) < since) continue;
      events.push({ id: `${s.server.id}:j:${nameOf(svc)}:${run.id}`, kind: "job", server: s.server, subject: nameOf(svc), status: run.status, ...(run.detail ? { detail: run.detail } : {}), at: run.started_at, href: serviceHref(svc) });
    }
  }
  return events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
}
