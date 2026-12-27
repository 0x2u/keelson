import "server-only";
import type { DatabaseSync } from "node:sqlite";
import { maySee, mayRole, type Account } from "@/lib/accounts-core";
import { refKey } from "@/lib/agent-core";
import { settleAside } from "@/lib/attention";
import { secondFactorEnrolled } from "@/lib/auth/store";
import { load } from "@/lib/data";
import { db } from "@/lib/db";
import { fleetSnapshots, peekSnapshots, subscribeFleet } from "@/lib/fleet-cache";
import { servicesOf, type ServerSnapshot } from "@/lib/fleet-cache-core";
import {
  INBOX_WINDOW_MS,
  NO_SETUP,
  inboxItems,
  inboxView,
  reconcile,
  type Episode,
  type EpisodeKind,
  type InboxItem,
  type InboxState,
  type InboxView,
  type Reconciled,
  type RestoreFact,
  type SetupFacts,
} from "@/lib/inbox-core";
import { canRunServices } from "@/lib/machine-core";
import { localBackups } from "@/lib/offsite-core";
import { releaseCheckSoon } from "@/lib/release-check";
import { serverAgent, serverProofs } from "@/lib/server-data";
import { visibleFleet } from "@/lib/visible-core";

// The notifications of the bell, from the fleet cache. Items are derived (lib/inbox-core.ts); what is stored is small: the
// cursor of what has been seen, what was read or put away, and when each standing condition began and ended.

const READ_KEPT_MS = 30 * 24 * 3600_000;

interface EpisodeRow {
  id: string;
  key: string;
  kind: EpisodeKind;
  server_id: string;
  server_name: string;
  subject: string;
  state: string;
  detail: string;
  at: number;
  resolved_at: number | null;
}

export interface InboxStore {
  /** The cursor and what was read or dismissed; the cursor starts at `now` the first time anything asks, so a new install starts clean. */
  state(now: number): InboxState;
  /** Open episodes, and those that ended inside the window. */
  episodes(now: number): Episode[];
  apply(changes: Reconciled): void;
  /** Everything up to `upTo` is read. */
  markAllRead(upTo: number): void;
  markRead(id: string, now: number): void;
  dismiss(id: string, now: number): void;
}

/** The bell of one account: what it read is its own, the episodes are everyone's. */
export function sqliteInboxStore(account: string, database: DatabaseSync = db()): InboxStore {
  const ids = (sql: string): Set<string> => new Set((database.prepare(sql).all(account) as { id: string }[]).map((r) => r.id));
  return {
    state(now) {
      database.prepare("INSERT OR IGNORE INTO inbox_state (account_id, seen_at) VALUES (?, ?)").run(account, now);
      const row = database.prepare("SELECT seen_at FROM inbox_state WHERE account_id = ?").get(account) as { seen_at: number };
      return { seenAt: row.seen_at, read: ids("SELECT id FROM inbox_read WHERE account_id = ?"), dismissed: ids("SELECT id FROM inbox_dismissed WHERE account_id = ?") };
    },
    episodes(now) {
      database.prepare("DELETE FROM inbox_episodes WHERE resolved_at IS NOT NULL AND resolved_at < ?").run(now - INBOX_WINDOW_MS);
      database.prepare("DELETE FROM inbox_read WHERE at < ?").run(now - READ_KEPT_MS);
      const rows = database.prepare("SELECT id, key, kind, server_id, server_name, subject, state, detail, at, resolved_at FROM inbox_episodes").all() as unknown as EpisodeRow[];
      return rows.map((r) => ({ id: r.id, key: r.key, kind: r.kind, serverId: r.server_id, serverName: r.server_name, subject: r.subject, state: r.state, detail: r.detail, at: r.at, resolvedAt: r.resolved_at }));
    },
    apply({ begin, end }) {
      if (begin.length === 0 && end.length === 0) return;
      database.exec("BEGIN");
      try {
        const finish = database.prepare("UPDATE inbox_episodes SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL");
        for (const e of end) finish.run(e.at, e.id);
        const insert = database.prepare("INSERT OR IGNORE INTO inbox_episodes (id, key, kind, server_id, server_name, subject, state, detail, at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)");
        for (const e of begin) insert.run(e.id, e.key, e.kind, e.serverId, e.serverName, e.subject, e.state, e.detail, e.at);
        database.exec("COMMIT");
      } catch (err) {
        database.exec("ROLLBACK");
        throw err;
      }
    },
    markAllRead(upTo) {
      database.exec("BEGIN");
      database.prepare("INSERT INTO inbox_state (account_id, seen_at) VALUES (?, ?) ON CONFLICT (account_id) DO UPDATE SET seen_at = MAX(seen_at, excluded.seen_at)").run(account, upTo);
      database.prepare("DELETE FROM inbox_read WHERE account_id = ?").run(account);
      database.exec("COMMIT");
    },
    markRead(id, now) {
      database.prepare("INSERT OR IGNORE INTO inbox_read (account_id, id, at) VALUES (?, ?, ?)").run(account, id, now);
    },
    dismiss(id, now) {
      database.prepare("INSERT OR IGNORE INTO inbox_dismissed (account_id, id, at) VALUES (?, ?, ?)").run(account, id, now);
    },
  };
}

// ---- Reading the fleet ---------------------------------------------------------------------------------------------------

interface Watch {
  /** Servers read at least once by this process: what they say from then on began while the dashboard was looking. */
  baselined: Set<string>;
  stop?: () => void;
  /** The facts that cost a call to the agents, read at most once a minute. */
  slow?: { at: number; value: Promise<Slow> };
}

const holder = globalThis as unknown as { keelsonInbox?: Watch };
const watch = (): Watch => (holder.keelsonInbox ??= { baselined: new Set() });

function reconcileNow(store: InboxStore, snapshots: readonly ServerSnapshot[], now: number): void {
  const w = watch();
  store.apply(reconcile(store.episodes(now), snapshots, now, w.baselined));
  for (const s of snapshots) if (s.reach !== "loading") w.baselined.add(s.server.id);
}

/**
 * Starts following the fleet: every change is reconciled into the episodes, so a service that goes down while nobody has the
 * dashboard open still has its start recorded. Once per process.
 */
function ensureWatching(store: InboxStore): void {
  const w = watch();
  if (w.stop) return;
  w.stop = subscribeFleet(() => {
    try {
      reconcileNow(store, peekSnapshots(), Date.now());
      settleAside(peekSnapshots(), Date.now());
    } catch (err) {
      console.warn(`inbox: could not record a change of the fleet (${(err as Error).message})`);
    }
  });
}

interface Slow {
  restores: RestoreFact[];
  alertsUntested: string[];
}

const SLOW_TTL_MS = 60_000;
const RESTORE_READS_MAX = 20;

async function readSlow(snapshots: readonly ServerSnapshot[]): Promise<Slow> {
  const restores: RestoreFact[] = [];
  const alertsUntested: string[] = [];
  let reads = 0;
  await Promise.all(
    snapshots
      .filter((s) => s.reach === "up" && canRunServices(s.server))
      .map(async (s) => {
        const proofs = await serverProofs(s.server.id);
        if (proofs.data && !proofs.data.items.some((p) => p.kind === "alert")) alertsUntested.push(s.server.name);
        for (const svc of servicesOf(s)) {
          if (!svc.database?.backups || reads >= RESTORE_READS_MAX) continue;
          reads++;
          const tests = await load(serverAgent(s.server.id).get("GET /v2/services/{ref}/restore-tests", { params: { ref: refKey(svc) }, query: { limit: 1 }, fresh: true }));
          if (tests.data) restores.push({ serverId: s.server.id, ref: { project: svc.project, service: svc.service, env: svc.env }, latest: tests.data.items[0] ?? null });
        }
      }),
  );
  return { restores, alertsUntested: alertsUntested.sort() };
}

function slow(snapshots: readonly ServerSnapshot[], now: number): Promise<Slow> {
  const w = watch();
  if (!w.slow || now - w.slow.at > SLOW_TTL_MS) {
    const value = readSlow(snapshots).catch((): Slow => ({ restores: [], alertsUntested: [] }));
    w.slow = { at: now, value };
  }
  return w.slow.value;
}

function setupFacts(snapshots: readonly ServerSnapshot[], alertsUntested: string[], account: Account): SetupFacts {
  // What is left to set up is an admin's to do. Anyone is told of their own second factor.
  const secondFactorOff = !secondFactorEnrolled(account.id);
  if (!mayRole(account, "admin")) return { ...NO_SETUP, secondFactorOff };
  const noBackup: SetupFacts["noBackup"] = [];
  for (const s of snapshots) {
    if (s.reach !== "up" || !canRunServices(s.server)) continue;
    for (const svc of servicesOf(s)) {
      if (svc.enabled && svc.database && !svc.database.backups?.last_run) noBackup.push({ name: `${svc.project}/${svc.service}${svc.env === "production" ? "" : `@${svc.env}`}`, ref: { project: svc.project, service: svc.service, env: svc.env } });
    }
  }
  const backupsHere = snapshots.flatMap((s) => {
    const databases = s.reach === "up" && canRunServices(s.server) ? localBackups(servicesOf(s)).length : 0;
    return databases > 0 ? [{ server: { id: s.server.id, name: s.server.name }, databases }] : [];
  });
  const release = releaseCheckSoon();
  return { ...NO_SETUP, secondFactorOff, alertsUntested, noBackup, backupsHere, update: release.status === "newer" && release.latest ? { tag: release.latest.tag } : null };
}

/** What the bell shows, about what the account may see: the fleet is followed whole, whoever asks. */
export async function loadInboxItems(account: Account, store: InboxStore = sqliteInboxStore(account.id), now: number = Date.now()): Promise<{ items: InboxItem[]; state: InboxState }> {
  const state = store.state(now); // first, so that a new install starts with nothing unread
  const snapshots = await fleetSnapshots();
  ensureWatching(store);
  reconcileNow(store, snapshots, now);
  const facts = await slow(snapshots, now);
  const seen = visibleFleet(account, snapshots);
  const sees = (serverId: string, project: string | undefined): boolean => account.projects === null || (project !== undefined && maySee(account, project) && seen.some((s) => s.server.id === serverId));
  const items = inboxItems({
    snapshots: seen,
    episodes: store.episodes(now).filter((e) => sees(e.serverId, e.kind === "service" ? e.subject.split("/", 1)[0] : undefined)),
    restores: facts.restores.filter((r) => sees(r.serverId, r.ref.project)),
    setup: setupFacts(snapshots, facts.alertsUntested, account),
    now,
  });
  return { items, state };
}

/** The bell's content: items, which are unread, the count. */
export async function loadInbox(account: Account, store?: InboxStore, now: number = Date.now()): Promise<InboxView> {
  const { items, state } = await loadInboxItems(account, store, now);
  return inboxView(items, state, now);
}

/** Marks everything the bell shows as read: the cursor moves to now, or past the newest item when an agent's clock runs ahead. */
export async function markAllRead(account: Account, now: number = Date.now()): Promise<void> {
  const store = sqliteInboxStore(account.id);
  const { items } = await loadInboxItems(account, store, now);
  store.markAllRead(Math.max(now, ...items.map((i) => i.at ?? 0)));
}

export function markRead(account: Account, id: string, now: number = Date.now()): void {
  sqliteInboxStore(account.id).markRead(id, now);
}

export function dismiss(account: Account, id: string, now: number = Date.now()): void {
  sqliteInboxStore(account.id).dismiss(id, now);
}
