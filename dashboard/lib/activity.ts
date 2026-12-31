import "server-only";
import { mayRole, type Account } from "@/lib/accounts-core";
import { all } from "@/lib/agent";
import { buildFeed, WINDOWS, type ActivityEvent, type ActivityFilter, type Feed, type ServerActivity } from "@/lib/activity-core";
import { recentAudit } from "@/lib/auth/store";
import { commitInfos } from "@/lib/commit-info";
import { load, type Loaded } from "@/lib/data";
import { servicesOf, type ServerSnapshot } from "@/lib/fleet-cache-core";
import { commitKey } from "@/lib/github-core";
import { canRunServices } from "@/lib/machine-core";
import { serverAgent } from "@/lib/server-data";
import { githubRepoOf } from "@/lib/source-archive-core";
import { seenFleet } from "@/lib/visible";

// What each agent is asked for, per server, to fill the feed: its deployments and services come from the fleet cache (no call),
// its audit log and its notification history are one bounded read each. The feed is the latest events, not an archive.
const AUDIT = 400;
const ALERTS = 200;
const DASHBOARD_AUDIT = 200;

async function serverActivity(s: ServerSnapshot, account: Account, window: number, now: number): Promise<ServerActivity> {
  const server = { id: s.server.id, name: s.server.name };
  const empty: ServerActivity = { server, deployments: [], services: [], audit: [], gaps: [] };
  if (s.reach !== "up") return { ...empty, unreachable: s.error ?? "it has not answered yet" };

  // The agent's audit log and its alerts are about the whole server: an account held to some projects has their deployments.
  if (account.projects !== null) return { ...empty, deployments: s.deployments, services: servicesOf(s) };

  const agent = serverAgent(s.server.id);
  const since = new Date(now - window).toISOString();
  const [audit, alerts] = await Promise.all([
    load(all(agent, "GET /v2/audit", { query: { since, limit: 200 } }, AUDIT)),
    load(all(agent, "GET /v2/notifications/history", { query: { limit: 200 } }, ALERTS)),
  ]);
  const gaps: ServerActivity["gaps"] = [];
  const note = (source: string, out: Loaded<unknown>) => {
    if (out.error !== undefined) gaps.push({ source, reason: out.error });
  };
  note("audit log", audit);
  note("alert history", alerts);
  return { server, deployments: s.deployments, services: servicesOf(s), audit: audit.data ?? [], ...(alerts.data ? { alerts: alerts.data } : {}), gaps };
}

/** The feed for a filter: every server asked at once, the dashboard's own audit entries added for an admin. A machine that only builds and is away says nothing. */
export async function loadActivity(filter: ActivityFilter): Promise<Feed> {
  const now = Date.now();
  const seen = await seenFleet();
  if (!seen) return buildFeed({ servers: [], dashboard: [], now, filter });
  const { account } = seen;
  const snapshots = seen.snapshots.filter((s) => canRunServices(s.server) || s.reach === "up");
  const servers = await Promise.all(snapshots.map((s) => serverActivity(s, account, WINDOWS[filter.window], now)));
  const feed = buildFeed({ servers, dashboard: mayRole(account, "admin") && account.projects === null ? recentAudit(DASHBOARD_AUDIT) : [], now, filter });
  // What the deployments put in service, by the name of its commit.
  const repoOf = (e: ActivityEvent): string | undefined => githubRepoOf(snapshots.find((s) => s.server.id === e.server?.id)?.projects.find((p) => p.name === e.project)?.source);
  const named = [...new Set([...feed.events, ...feed.failures])].flatMap((event) => {
    const repo = event.commit && repoOf(event);
    return repo ? [{ event, ref: { repo, sha: event.commit as string } }] : [];
  });
  const commits = await commitInfos(named.map((n) => n.ref));
  for (const { event, ref } of named) event.title = commits[commitKey(ref.repo, ref.sha)]?.message;
  return feed;
}
