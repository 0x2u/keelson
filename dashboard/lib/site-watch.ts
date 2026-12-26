import "server-only";
import type { DatabaseSync } from "node:sqlite";
import type { ProxyRoute, Ref, SiteOutcome, SiteReport, SiteVisit } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { db } from "@/lib/db";
import { visitSite } from "@/lib/domain-probe";
import { canRunServices } from "@/lib/machine-core";
import { getCredentials, listServers, type ServerCredentials } from "@/lib/servers";
import { isNextDoor, judgeVisit, look, sitesOf, type Outlook, type Seen, type Site, type SiteCheck, type SiteOutage } from "@/lib/site-watch-core";

// Whether visitors get the sites, asked every minute with nothing to set up. A server cannot see its own sites the way the
// internet does (a broken name, a closed port), so another one visits them, or this dashboard when there is no other. This
// dashboard has no channel of its own: the server of the site sends the alert, or another one when it cannot.

const EVERY_MS = 60_000;
/** The agent takes this many hosts in a request (apitypes.MaxSiteVisits). */
const BATCH = 20;
/** Status pages go back 30 days. */
const KEEP_MS = 31 * 86_400_000;

export interface SiteHost {
  routes(server: ServerCredentials): Promise<ProxyRoute[]>;
  /** The visits, from a server or, with null, from here. */
  visit(from: ServerCredentials | null, hosts: string[]): Promise<SiteVisit[]>;
  /** Has `by` tell its channels, and says how many there are; 0 when it does not send this event. */
  report(by: ServerCredentials, report: SiteReport): Promise<number>;
}

const realHost: SiteHost = {
  routes: async (server) => (await agentFor(server).get("GET /v2/server/proxy", {})).routes,
  visit: async (from, hosts) => {
    if (from === null) return Promise.all(hosts.map((h) => visitSite(h)));
    const out: SiteVisit[] = [];
    for (let i = 0; i < hosts.length; i += BATCH) out.push(...(await agentFor(from).send("POST /v2/sites/visit", { body: { hosts: hosts.slice(i, i + BATCH) } })).sites);
    return out;
  },
  report: async (by, report) => (await agentFor(by).send("POST /v2/notifications/site", { body: report })).channels.length,
};

interface Row {
  server_id: string;
  host: string;
  project: string | null;
  service: string | null;
  env: string | null;
  outcome: SiteOutcome;
  status: number | null;
  duration_ms: number | null;
  checked_at: number;
  checked_from: string | null;
  up_at: number | null;
  failing_since: number | null;
  down: number;
  told_by: string | null;
}

/** `toldBy`: the server whose channels were told, "" when the one of the site does not send this, null while nobody was asked. */
type Kept = SiteCheck & { toldBy: string | null };

const refOf = (r: Pick<Row, "project" | "service" | "env">): Ref | null => (r.project !== null && r.service !== null && r.env !== null ? { project: r.project, service: r.service, env: r.env } : null);

function kept(database: DatabaseSync): Kept[] {
  return (database.prepare("SELECT * FROM site_checks").all() as unknown as Row[]).map((r) => ({
    serverId: r.server_id,
    host: r.host,
    service: refOf(r),
    outcome: r.outcome,
    status: r.status,
    durationMs: r.duration_ms,
    checkedAt: r.checked_at,
    from: r.checked_from,
    upAt: r.up_at,
    failingSince: r.failing_since,
    down: r.down === 1,
    toldBy: r.told_by,
  }));
}

/** What the last visits found, of every site. */
export const siteChecks = (database: DatabaseSync = db()): SiteCheck[] => kept(database);

/** The periods visitors did not get a service, over what is kept. */
export function siteOutages(serverId: string, ref: Ref, database: DatabaseSync = db()): SiteOutage[] {
  return database
    .prepare("SELECT started_at AS start, ended_at AS end FROM site_outages WHERE server_id = ? AND project = ? AND service = ? AND env = ? ORDER BY started_at")
    .all(serverId, ref.project, ref.service, ref.env)
    .map((r) => ({ start: Number(r.start), end: r.end === null ? null : Number(r.end) }));
}

/** Has the outage told, by the server of the site if it can: its answer stands, also when its settings leave the event out. */
async function tell(host: SiteHost, owner: ServerCredentials, others: readonly ServerCredentials[], report: SiteReport): Promise<string | null> {
  if (owner.deploySecret !== null) {
    try {
      return (await host.report(owner, report)) > 0 ? owner.id : "";
    } catch {
      // Too old for this, or gone since: another one says it.
    }
  }
  for (const by of others) {
    try {
      if ((await host.report(by, report)) > 0) return by.id;
    } catch {
      // the next one is asked
    }
  }
  return null;
}

async function watchServer(host: SiteHost, owner: ServerCredentials, others: readonly ServerCredentials[], now: number, database: DatabaseSync): Promise<void> {
  let sites: Site[];
  let declared: Set<string>;
  try {
    const routes = await host.routes(owner);
    sites = sitesOf(routes);
    declared = new Set(routes.flatMap((r) => r.hosts.map((h) => h.toLowerCase())));
  } catch {
    return; // no proxy, or a server that does not answer, which has its own alert
  }
  const before = new Map(kept(database).filter((k) => k.serverId === owner.id).map((k) => [k.host, k]));
  for (const k of before.values()) {
    if (declared.has(k.host)) continue;
    database.prepare("DELETE FROM site_checks WHERE server_id = ? AND host = ?").run(owner.id, k.host);
    database.prepare("UPDATE site_outages SET ended_at = ? WHERE server_id = ? AND host = ? AND ended_at IS NULL").run(now, owner.id, k.host);
  }
  if (sites.length === 0) return;

  const from = (s: ServerCredentials | null): Outlook => ({ server: s?.name ?? null, visit: (hosts) => host.visit(s, hosts) });
  const here = from(null);
  const seen = await look(sites.map((s) => s.host), [...others.map(from), ...(isNextDoor(owner) ? [] : [here])], here);
  for (const site of sites) {
    const visit = seen.get(site.host);
    if (visit) await settle(host, owner, others, site, visit, before.get(site.host), now, database);
  }
}

async function settle(host: SiteHost, owner: ServerCredentials, others: readonly ServerCredentials[], site: Site, visit: Seen, before: Kept | undefined, now: number, database: DatabaseSync): Promise<void> {
  const { memory, change } = judgeVisit(before, visit.outcome, now);
  const ref = site.service;
  let toldBy = memory.down ? (before?.toldBy ?? null) : null;
  // A server removed during the visits has no row to refer to.
  const save = database.prepare(
    `INSERT INTO site_checks (server_id, host, project, service, env, outcome, status, duration_ms, checked_at, checked_from, up_at, failing_since, down, told_by)
     SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM servers WHERE id = ?
     ON CONFLICT (server_id, host) DO UPDATE SET project = excluded.project, service = excluded.service, env = excluded.env, outcome = excluded.outcome, status = excluded.status, duration_ms = excluded.duration_ms,
       checked_at = excluded.checked_at, checked_from = excluded.checked_from, up_at = excluded.up_at, failing_since = excluded.failing_since, down = excluded.down, told_by = excluded.told_by`,
  );
  const write = () =>
    save.run(site.host, ref?.project ?? null, ref?.service ?? null, ref?.env ?? null, visit.outcome, visit.status ?? null, visit.duration_ms, now, visit.from, memory.upAt, memory.failingSince, memory.down ? 1 : 0, toldBy, owner.id);
  // Written before anybody is told: a stop in between tells late rather than twice.
  write();
  if (change === "down") {
    database
      .prepare("INSERT OR IGNORE INTO site_outages (server_id, host, project, service, env, started_at) SELECT id, ?, ?, ?, ?, ? FROM servers WHERE id = ?")
      .run(site.host, ref?.project ?? null, ref?.service ?? null, ref?.env ?? null, memory.failingSince, owner.id);
  }
  if (change === "recovered") database.prepare("UPDATE site_outages SET ended_at = ? WHERE server_id = ? AND host = ? AND ended_at IS NULL").run(now, owner.id, site.host);

  const report = (state: SiteReport["state"], since: number): SiteReport => ({ host: site.host, ...(ref ? { service: ref } : {}), server: owner.name, state, since: new Date(since).toISOString(), outcome: visit.outcome, ...(visit.status ? { status: visit.status } : {}) });
  if (memory.down && toldBy === null) {
    toldBy = await tell(host, owner, others, report("unreachable", memory.failingSince ?? now));
    if (toldBy !== null) write();
  } else if (change === "recovered" && before?.toldBy) {
    await tell(host, owner, others, report("recovered", before.failingSince ?? now));
  }
}

/** One visit of every site of every server. */
export async function watchSites(host: SiteHost = realHost, now: number = Date.now(), database: DatabaseSync = db()): Promise<void> {
  // A machine that only builds (a laptop) is on nobody's side of the internet for long.
  const servers = listServers().filter(canRunServices).flatMap((s) => getCredentials(s.id) ?? []);
  await Promise.all(servers.map((owner) => watchServer(host, owner, servers.filter((s) => s.id !== owner.id && s.deploySecret !== null), now, database)));
  database.prepare("DELETE FROM site_outages WHERE ended_at < ?").run(now - KEEP_MS);
}

const holder = globalThis as unknown as { keelsonSiteWatch?: NodeJS.Timeout };

export function startSiteWatch(): void {
  if (holder.keelsonSiteWatch) return;
  let looking = false;
  holder.keelsonSiteWatch = setInterval(async () => {
    if (looking) return;
    looking = true;
    try {
      await watchSites();
    } catch (err) {
      console.warn(`could not visit the sites: ${(err as Error).message}`);
    } finally {
      looking = false;
    }
  }, EVERY_MS);
  holder.keelsonSiteWatch.unref();
}
