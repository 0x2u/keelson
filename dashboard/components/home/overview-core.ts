import { servicesOf, type ServerSnapshot } from "@/lib/fleet-cache-core";
import { canRunServices } from "@/lib/machine-core";

// The numbers of the Overview's tiles, from what the servers said: how many services serve, what was deployed over the last
// day hour by hour, and what failed. Pure. A server that does not answer adds nothing it last said to "the last 24 hours".

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const FAILED: Record<string, true> = { failed: true, rolled_back: true, rollback_failed: true };

export interface OverviewStats {
  servers: { total: number; answering: number };
  services: { total: number; live: number; down: number; trouble: number };
  /** The deployments created over the last 24 hours, by hour, oldest first. */
  deployments: { total: number; failed: number; hours: { count: number; failed: number; from: number }[] };
  /** Failed deployments and failed job runs over the last 24 hours. */
  failures: { total: number; deployments: number; jobs: number };
}

export function overviewStats(snapshots: readonly Pick<ServerSnapshot, "server" | "reach" | "projects" | "deployments">[], now: number): OverviewStats {
  const runners = snapshots.filter((s) => canRunServices(s.server));
  const up = snapshots.filter((s) => s.reach === "up");
  // Services stopped on purpose are not counted: they are not meant to serve.
  const services = runners.flatMap((s) => servicesOf(s)).filter((s) => s.enabled && s.state !== "stopped");
  const since = now - DAY;
  const start = now - 23 * HOUR - (now % HOUR);
  const hours = Array.from({ length: 24 }, (_, i) => ({ count: 0, failed: 0, from: start + i * HOUR }));
  let total = 0;
  let failed = 0;
  let jobs = 0;
  for (const s of up) {
    for (const d of s.deployments) {
      const at = Date.parse(d.created_at);
      if (!(at >= since) || at > now) continue;
      const bad = Object.hasOwn(FAILED, d.status);
      const slot = hours[Math.min(23, Math.max(0, Math.floor((at - start) / HOUR)))];
      total++;
      slot.count++;
      if (bad) {
        failed++;
        slot.failed++;
      }
    }
    for (const svc of servicesOf(s)) {
      const run = svc.job?.last_run;
      if (run?.status === "failed" && Date.parse(run.started_at) >= since) jobs++;
    }
  }
  return {
    servers: { total: runners.length, answering: runners.filter((s) => s.reach === "up").length },
    services: {
      total: services.length,
      live: services.filter((s) => s.state === "live").length,
      down: services.filter((s) => s.state === "down").length,
      trouble: services.filter((s) => s.state === "degraded" || s.state === "blocked" || s.state === "stale").length,
    },
    deployments: { total, failed, hours },
    failures: { total: failed + jobs, deployments: failed, jobs },
  };
}
