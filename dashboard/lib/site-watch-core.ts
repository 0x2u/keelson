import type { Availability, Incident, ProxyRoute, Ref, SiteOutcome, SiteVisit } from "@/contract/types";
import { isHostname, cleanHostname, privateReason, urlHost } from "@/lib/address-core";

// Whether visitors get the sites the servers serve: which hosts to visit, what a visit changes, and when it is an outage. Pure:
// lib/site-watch.ts has the visits made, keeps what they found and has the alerts sent.

/** How long a site must fail before it is an outage: a restart, or a visit that got lost, is over well before. */
export const DOWN_AFTER_MS = 3 * 60_000;
/** After a longer silence between two visits, the failures before it say nothing of the ones after. */
const GAP_MS = 5 * 60_000;

/** A host to visit, and the service visitors find there when it is one. */
export interface Site {
  host: string;
  service: Ref | null;
}

/** The environments of pull requests come and go: `pr-12`, as the agent names them. */
const PREVIEW = /^pr-[1-9]\d*$/;

/**
 * The hosts of a server worth a visit, each once. Left out: what no visitor can type (a wildcard, an address), previews, and a
 * route whose service is down or that lets nobody in, which the agent already says.
 */
export function sitesOf(routes: readonly ProxyRoute[]): Site[] {
  const sites = new Map<string, Site>();
  for (const r of routes) {
    if (!r.running || r.closed || (r.service && PREVIEW.test(r.service.env))) continue;
    for (const raw of r.hosts) {
      const host = cleanHostname(raw);
      if (!isHostname(host)) continue;
      const known = sites.get(host);
      if (!known) sites.set(host, { host, service: r.service ?? null });
      else known.service ??= r.service ?? null;
    }
  }
  return [...sites.values()];
}

/** What is remembered of a site between two visits (times in milliseconds). */
export interface SiteMemory {
  /** The last time it worked; null when it never did. */
  upAt: number | null;
  /** Since when it fails; null while it works. */
  failingSince: number | null;
  /** Its failure lasted long enough to be an outage. */
  down: boolean;
  checkedAt: number;
}

export interface Verdict {
  memory: SiteMemory;
  /** What this visit changed: an outage began, or ended. */
  change: "down" | "recovered" | null;
}

/**
 * What a visit says of a site. A site that never worked from outside has no outage: it may not be meant to (a private name, a
 * domain not pointed at the server yet), and its page says what the visits find.
 */
export function judgeVisit(before: SiteMemory | undefined, outcome: SiteOutcome, now: number): Verdict {
  if (outcome === "up") return { memory: { upAt: now, failingSince: null, down: false, checkedAt: now }, change: before?.down ? "recovered" : null };
  const upAt = before?.upAt ?? null;
  const stale = before !== undefined && !before.down && now - before.checkedAt > GAP_MS;
  const failingSince = (stale ? null : before?.failingSince) ?? now;
  const down = before?.down === true || (upAt !== null && now - failingSince >= DOWN_AFTER_MS);
  return { memory: { upAt, failingSince, down, checkedAt: now }, change: down && !before?.down ? "down" : null };
}

/**
 * Whether a server is known to share this dashboard's machine or private network: seen from here, its sites work even when
 * nobody outside gets them.
 */
export function isNextDoor(server: { transport: "direct" | "relay"; url: string }): boolean {
  if (server.transport === "relay") return false;
  const host = urlHost(server.url);
  return host === null || !host.includes(".") || host.endsWith(".internal") || host.endsWith(".local") || privateReason(host) !== null;
}

/** One place sites are visited from. */
export interface Outlook {
  visit(hosts: string[]): Promise<SiteVisit[]>;
  /** The server that visits; null for this dashboard. */
  server: string | null;
}

export type Seen = SiteVisit & { from: string | null };

/** Two places must agree that a site fails, when there are two. */
const OPINIONS = 2;

/**
 * Visits the hosts from the first of these places that can, and asks a second one about those that fail. `here` is the last
 * resort: when nobody outside can visit, and when a name could not be resolved, which may be the fault of the resolver of the
 * place that asked. A host nothing certain is known of is left out.
 */
export async function look(hosts: string[], outside: readonly Outlook[], here: Outlook): Promise<Map<string, Seen>> {
  const seen = new Map<string, Seen>();
  let left = hosts;
  let opinions = 0;
  const ask = async (from: Outlook): Promise<boolean> => {
    let visits: SiteVisit[];
    try {
      visits = await from.visit(left);
    } catch {
      return false; // an agent that is too old, or that went away meanwhile
    }
    for (const v of visits) {
      const known = seen.get(v.host);
      if (!known || known.outcome === "unresolved" || v.outcome === "up") seen.set(v.host, { ...v, from: from.server });
    }
    left = left.filter((h) => seen.get(h)?.outcome !== "up");
    return true;
  };
  for (const from of outside) {
    if (left.length === 0 || opinions === OPINIONS) break;
    if (await ask(from)) opinions++;
  }
  if (opinions === 0) {
    await ask(here);
  } else {
    left = left.filter((h) => seen.get(h)?.outcome === "unresolved");
    if (left.length > 0) {
      const doubtful = left;
      await ask(here);
      // It works from here, where the name may come from a hosts file: neither an outage nor the proof there is none.
      for (const h of doubtful) if (seen.get(h)?.outcome === "up") seen.delete(h);
    }
  }
  return seen;
}

const WHY: Record<SiteOutcome, string> = {
  up: "it answers",
  error: "it answers with an error",
  no_name: "its name leads to no address",
  unresolved: "its name cannot be resolved",
  bad_certificate: "browsers refuse its certificate",
  unreachable: "nothing answers at its address",
  private: "its name leads to a private address",
};

/** Why visitors do not get a site, in a few words. */
export const siteReason = (outcome: SiteOutcome, status?: number | null): string => (outcome === "error" && status ? `${WHY.error} (HTTP ${status})` : (WHY[outcome] ?? "it does not answer"));

/** What the pages know of a site. */
export interface SiteCheck extends SiteMemory {
  serverId: string;
  host: string;
  service: Ref | null;
  outcome: SiteOutcome;
  status: number | null;
  durationMs: number | null;
  /** The server that visited; null for this dashboard. */
  from: string | null;
}

/** A period visitors did not get a service, seen from outside (milliseconds; `end` null while it lasts). */
export interface SiteOutage {
  start: number;
  end: number | null;
}

/** The agent answers at most this many incidents: with as many, what was added could not be told from what it left out. */
const AGENT_INCIDENTS = 50;

/** The record of a service with the outages only seen from outside: what overlaps is one incident. */
export function withOutages(a: Availability, outages: readonly SiteOutage[], now: number): Availability {
  if (outages.length === 0 || a.since === null || a.incidents.length >= AGENT_INCIDENTS) return a;
  const from = Date.parse(a.since);
  const spans = [...a.incidents.map((i) => ({ start: Date.parse(i.start), end: i.end === null ? null : Date.parse(i.end) })), ...outages.filter((o) => (o.end ?? now) > from).map((o) => ({ start: Math.max(o.start, from), end: o.end }))].sort((x, y) => x.start - y.start);
  const merged: SiteOutage[] = [];
  for (const s of spans) {
    const last = merged.at(-1);
    if (last && s.start <= (last.end ?? Infinity)) last.end = last.end === null || s.end === null ? null : Math.max(last.end, s.end);
    else merged.push({ ...s });
  }
  const seconds = (list: readonly SiteOutage[]): number => list.reduce((n, s) => n + Math.max(0, (s.end ?? now) - Math.max(s.start, from)) / 1000, 0);
  const before = seconds(a.incidents.map((i) => ({ start: Date.parse(i.start), end: i.end === null ? null : Date.parse(i.end) })));
  const down = Math.min(a.covered_seconds, a.down_seconds + Math.max(0, Math.round(seconds(merged) - before)));
  const incidents = merged.reverse().map((s): Incident => ({ start: new Date(s.start).toISOString(), end: s.end === null ? null : new Date(s.end).toISOString(), duration_seconds: Math.round(((s.end ?? now) - s.start) / 1000) }));
  return { ...a, incidents, down_seconds: down, uptime_percent: a.uptime_percent === null || a.covered_seconds <= 0 ? a.uptime_percent : 100 * (1 - down / a.covered_seconds) };
}
