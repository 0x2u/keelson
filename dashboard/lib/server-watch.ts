import "server-only";
import type { ServerReportState } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { db } from "@/lib/db";
import { judge, type Look, type Outage } from "@/lib/server-watch-core";
import { getCredentials, lastSeen, listServers, type ServerCredentials } from "@/lib/servers";

// A server that is gone cannot say so, and this dashboard has no channel of its own: it asks a server that answers to send the
// alert on its channels. With a single server there is nobody to ask, and the heartbeat of its agent is what tells.

const EVERY_MS = 60_000;

export interface WatchHost {
  answers(server: ServerCredentials): Promise<boolean>;
  /** Has `by` tell its channels, and says how many there are; 0 when it does not send this event. */
  report(by: ServerCredentials, about: string, state: ServerReportState, since: number): Promise<number>;
}

const realHost: WatchHost = {
  answers: (server) => agentFor(server).healthy(),
  report: async (by, about, state, since) =>
    (await agentFor(by).send("POST /v2/notifications/server", { body: { server: about, state, since: new Date(since).toISOString() } })).channels.length,
};

export function outages(): Map<string, Outage> {
  const rows = db().prepare("SELECT server_id, since, told_by FROM server_outages").all() as unknown as { server_id: string; since: number; told_by: string | null }[];
  return new Map(rows.map((r) => [r.server_id, { since: r.since, toldBy: r.told_by }]));
}

/** One look at every server. */
export async function watchServers(host: WatchHost = realHost, now: number = Date.now()): Promise<void> {
  const servers = listServers().flatMap((s) => getCredentials(s.id) ?? []);
  if (servers.length < 2) return;
  const looks = await Promise.all(servers.map(async (s): Promise<Look> => ({ id: s.id, name: s.name, known: lastSeen(s.id) !== null, answers: await host.answers(s) })));
  const { begin, tell, end } = judge(looks, outages(), now);

  // Who can be asked: it answers, and this dashboard may write to it.
  const messengers = servers.filter((s, i) => looks[i].answers && s.deploySecret !== null);
  const report = async (about: string, state: ServerReportState, since: number): Promise<string | null> => {
    for (const by of messengers) {
      if (by.name === about) continue;
      try {
        if ((await host.report(by, about, state, since)) > 0) return by.id;
      } catch {
        // An agent that is too old, or that went away meanwhile: the next one is asked.
      }
    }
    return null;
  };

  // A server removed during the look has no row to refer to.
  const start = db().prepare("INSERT OR IGNORE INTO server_outages (server_id, since) SELECT id, ? FROM servers WHERE id = ?");
  for (const id of begin) start.run(now, id);
  for (const o of tell) {
    const by = await report(o.name, "unreachable", o.since);
    if (by) db().prepare("UPDATE server_outages SET told_by = ? WHERE server_id = ?").run(by, o.id);
  }
  for (const o of end) {
    db().prepare("DELETE FROM server_outages WHERE server_id = ?").run(o.id);
    if (o.told) await report(o.name, "recovered", o.since);
  }
}

const holder = globalThis as unknown as { keelsonServerWatch?: NodeJS.Timeout };

export function startServerWatch(): void {
  if (holder.keelsonServerWatch) return;
  let looking = false;
  // The first look is after a while: a machine that connects out needs a moment to be back after a restart.
  holder.keelsonServerWatch = setInterval(async () => {
    if (looking) return;
    looking = true;
    try {
      await watchServers();
    } catch (err) {
      console.warn(`could not look at the servers: ${(err as Error).message}`);
    } finally {
      looking = false;
    }
  }, EVERY_MS);
  holder.keelsonServerWatch.unref();
}
