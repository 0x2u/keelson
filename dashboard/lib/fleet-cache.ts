import "server-only";
import type { ConnectionView, DeploymentSummary, HostHealth, Observed, ProjectView, ProxyView, ServerEvent, ServerInfo, System } from "@/contract/types";
import { all, agentFor, type AgentClient } from "@/lib/agent";
import { isNotFound } from "@/lib/agent-core";
import { follow } from "@/lib/agent-follow";
import {
  DEPLOYMENTS_KEPT,
  applyEvent,
  down,
  emptySnapshot,
  loaded,
  mapLimit,
  mergeRefresh,
  withProject,
  withoutProject,
  type FleetChange,
  type Loaded,
  type Refresh,
  type ServerMeta,
  type ServerSnapshot,
  type Slice,
} from "@/lib/fleet-cache-core";
import { canRunServices } from "@/lib/machine-core";
import { relayStatus } from "@/lib/relay";
import { certificateEnd, getCredentials, lastSeen, listServers, markSeen, type ServerSummary } from "@/lib/servers";

// What the dashboard knows about each server, kept current by the server's event stream (GET /v2/events) instead of being
// read again by every page. One feed per server holds a snapshot; pages read it, the browser's stream (app/api/fleet/stream)
// hears what changed. The rules of what an event changes are in fleet-cache-core.ts.

/** Events that arrive together ask for the same reads: they are done once, after this pause. */
const REFRESH_DELAY_MS = 150;
/**
 * What no event tells is read again at this pace, for the whole dashboard, not per page: the host's load and memory, and
 * the services and deployments (a service's health, a job's run, anything an event was lost for).
 */
const SYSTEM_EVERY_MS = 30_000;
/** How many projects are read at once on a full load. */
const PROJECT_READS = 4;
/** How long a page waits for a server that has not answered yet before it shows what it has. */
const FIRST_LOAD_WAIT_MS = 6_000;

export interface FeedDeps {
  meta: ServerMeta;
  /** The client for the next request: the credentials are read again each time, so an edited server takes effect. */
  client: () => AgentClient;
  lastSeen: number | null;
  onChange: (change: FleetChange) => void;
  /** The agent answered at this time (milliseconds). */
  onSeen?: (at: number) => void;
  now?: () => number;
  /** Tests: the reconnection delay and its randomness, and the system's pace. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
  systemEveryMs?: number;
  refreshDelayMs?: number;
}

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** One server's snapshot, loaded in full, then patched by its events and read again where an event only announces a change. */
export class ServerFeed {
  private current: ServerSnapshot;
  private readonly abort = new AbortController();
  private readonly firstLoad = Promise.withResolvers<void>();
  private loading: Promise<void> | undefined;
  /** Events that arrived while a full load ran: the load may be older than they are, so they are applied after it. */
  private held: ServerEvent[] = [];
  private pending: Refresh[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private systemTimer: ReturnType<typeof setInterval> | undefined;
  private started = false;

  constructor(private readonly deps: FeedDeps) {
    this.current = emptySnapshot(deps.meta, deps.lastSeen);
  }

  get snapshot(): ServerSnapshot {
    return this.current;
  }

  /** Resolves when the first load has ended, whether the agent answered or not. */
  get ready(): Promise<void> {
    return this.firstLoad.promise;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.run();
  }

  stop(): void {
    this.abort.abort();
    clearTimeout(this.timer);
    clearInterval(this.systemTimer);
    this.firstLoad.resolve();
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private set(next: ServerSnapshot, slices: Slice[]): void {
    this.current = next;
    if (slices.length > 0) this.deps.onChange({ serverId: this.deps.meta.id, slices });
  }

  private async run(): Promise<void> {
    await this.load();
    this.firstLoad.resolve();
    const every = this.deps.systemEveryMs ?? SYSTEM_EVERY_MS;
    this.systemTimer = setInterval(() => {
      if (this.current.reach !== "up" || !this.current.server.serves) return;
      // One after the other: a reconcile drops itself when the snapshot moved during its read.
      void this.refresh([{ kind: "system" }]).then(() => this.reconcile());
    }, every);
    this.systemTimer.unref?.();
    const signal = this.abort.signal;
    await follow({
      signal,
      sleep: this.deps.sleep,
      random: this.deps.random,
      // The first connection continues after what the load saw; with no load to resume from, the stream starts now and
      // the load that its connection triggers brings the state.
      after: this.current.reach === "up" ? String(this.current.lastEventSeq) : undefined,
      connect: async (lastEventId, s) => this.deps.client().events("GET /v2/events", { lastEventId, signal: s }),
      // The agent ends a stream it cannot go on with by an `error` frame, which is no event: it has no sequence number.
      onFrame: (frame) => {
        if (frame.event !== "error") this.onEvent(frame.data);
      },
      onState: (state) => {
        if (!state.connected) {
          this.set(down(this.current, state.error ?? "the event stream ended"), ["status"]);
        } else if (this.current.reach !== "up") {
          void this.load();
        }
      },
    });
  }

  /**
   * Reads the services and the deployments again and keeps them when they changed; a page hears of a change only. A pass
   * that overlaps an event or another read is dropped, so an older answer never replaces what the stream just said.
   */
  private async reconcile(): Promise<void> {
    const before = this.current;
    const client = this.deps.client();
    let projects: ProjectView[];
    let deployments: DeploymentSummary[];
    try {
      [projects, deployments] = await Promise.all([readProjects(client), client.get("GET /v2/deployments", { query: { limit: DEPLOYMENTS_KEPT } }).then((p) => p.items)]);
    } catch {
      return; // the stream's state is the verdict on the agent
    }
    if (this.current !== before) return;
    const changed: Slice[] = [];
    if (JSON.stringify(projects) !== JSON.stringify(before.projects)) changed.push("projects", "services");
    if (JSON.stringify(deployments) !== JSON.stringify(before.deployments)) changed.push("deployments");
    if (changed.length > 0) this.set({ ...before, projects, deployments }, changed);
  }

  private onEvent(event: ServerEvent): void {
    if (this.loading) {
      this.held.push(event);
      return;
    }
    const applied = applyEvent(this.current, event);
    this.set(applied.snapshot, applied.changed);
    if (applied.refresh.length > 0) this.schedule(applied.refresh);
  }

  /** Reads what the events announced, after a short pause so that a burst costs one read. */
  private schedule(refresh: Refresh[]): void {
    this.pending = mergeRefresh(this.pending, refresh);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const todo = this.pending;
      this.pending = [];
      void this.refresh(todo);
    }, this.deps.refreshDelayMs ?? REFRESH_DELAY_MS);
    this.timer.unref?.();
  }

  /** Reads these parts again now. A failure keeps what the snapshot had: the event stream, not a read, tells that the agent is gone. */
  async refresh(refresh: readonly Refresh[]): Promise<void> {
    if (refresh.some((r) => r.kind === "all")) return this.load();
    for (const r of refresh) {
      try {
        await this.read(r);
      } catch {
        // the snapshot keeps its last data; the stream's state is the verdict on the agent
      }
    }
  }

  private async read(r: Refresh): Promise<void> {
    const client = this.deps.client();
    switch (r.kind) {
      case "all":
        return this.load();
      case "info": {
        const info = await client.get("GET /v2/info", {});
        this.set({ ...this.current, info }, ["info"]);
        return;
      }
      case "system": {
        const system = await client.get("GET /v2/system", {});
        // The agent keeps its answer a few minutes: asking at the pace of the system costs it nothing. An agent from before
        // the endpoint has no answer, and the page says so.
        const health = await client.get("GET /v2/system/health", {}).catch(() => this.current.health);
        this.set({ ...this.current, system, health }, ["system"]);
        return;
      }
      case "proxy": {
        const proxy = await client.get("GET /v2/server/proxy", {});
        this.set({ ...this.current, proxy }, ["proxy"]);
        return;
      }
      case "connections": {
        const connections = await all(client, "GET /v2/connections", {});
        this.set({ ...this.current, connections }, ["connections"]);
        return;
      }
      case "observed": {
        const observed = await all(client, "GET /v2/server/observed", {});
        this.set({ ...this.current, observed }, ["observed"]);
        return;
      }
      case "projects": {
        const projects = await readProjects(client);
        this.set({ ...this.current, projects }, ["projects", "services"]);
        return;
      }
      case "project":
        try {
          const view = await client.get("GET /v2/projects/{project}", { params: { project: r.project } });
          this.set(withProject(this.current, view), ["projects", "services"]);
        } catch (err) {
          if (!isNotFound(err)) throw err;
          this.set(withoutProject(this.current, r.project), ["projects", "services"]);
        }
    }
  }

  /** Reads the whole server. Calls that arrive while a load runs share it. */
  load(): Promise<void> {
    this.loading ??= this.loadNow();
    return this.loading;
  }

  private async loadNow(): Promise<void> {
    try {
      const data = await loadAll(this.deps.client(), this.deps.meta.serves, this.current);
      const at = this.now();
      this.current = loaded(this.current, data, at);
      this.deps.onSeen?.(at);
      this.deps.onChange({ serverId: this.deps.meta.id, slices: ["status", "info", "system", "projects", "services", "deployments", "proxy", "observed", "connections"] });
    } catch (err) {
      this.set(down(this.current, reason(err)), ["status"]);
    }
    // Events that came during the load are applied over it, those the load already saw are skipped by their number.
    const held = this.held;
    this.held = [];
    this.loading = undefined;
    for (const event of held) if (event.seq > this.current.lastEventSeq || event.type === "resync") this.onEvent(event);
  }
}

/** Every project of the server with its view: the services, environments and routes. */
export async function readProjects(client: AgentClient): Promise<ProjectView[]> {
  const summaries = await all(client, "GET /v2/projects", {});
  return mapLimit(summaries, PROJECT_READS, (p) => client.get("GET /v2/projects/{project}", { params: { project: p.name } }));
}

/**
 * Reads a server: its info and projects are required (without them the server is down), the rest degrades to what the
 * snapshot already had so that one failing endpoint does not hide a server that answers.
 */
async function loadAll(client: AgentClient, serves: boolean, previous: ServerSnapshot): Promise<Loaded> {
  const info: ServerInfo = await client.get("GET /v2/info", {});
  const keep = <T>(read: Promise<T>, fallback: T): Promise<T> => read.catch(() => fallback);
  const [system, health, projects, deployments, proxy, observed, connections] = await Promise.all([
    keep<System | undefined>(client.get("GET /v2/system", {}), previous.system),
    keep<HostHealth | undefined>(client.get("GET /v2/system/health", {}), previous.health),
    serves ? readProjects(client) : Promise.resolve<ProjectView[]>([]),
    serves ? client.get("GET /v2/deployments", { query: { limit: DEPLOYMENTS_KEPT } }).then((p): DeploymentSummary[] => p.items) : Promise.resolve<DeploymentSummary[]>([]),
    serves ? keep<ProxyView | undefined>(client.get("GET /v2/server/proxy", {}), previous.proxy) : Promise.resolve(undefined),
    serves ? keep<Observed[]>(all(client, "GET /v2/server/observed", {}), previous.observed) : Promise.resolve<Observed[]>([]),
    serves ? keep<ConnectionView[]>(all(client, "GET /v2/connections", {}), previous.connections) : Promise.resolve<ConnectionView[]>([]),
  ]);
  return { info, system, health, projects, deployments, proxy, observed, connections };
}

// --- The fleet: one feed per registered server -------------------------------------------------------------------------

type Listener = (change: FleetChange) => void;

interface Fleet {
  feeds: Map<string, ServerFeed>;
  listeners: Set<Listener>;
}

// One fleet per process, kept across dev hot reloads: a reload must not leave a second stream open to every agent.
const holder = globalThis as unknown as { keelsonFleet?: Fleet };
const fleet = (): Fleet => (holder.keelsonFleet ??= { feeds: new Map(), listeners: new Set() });

function metaOf(s: Pick<ServerSummary, "id" | "name" | "url" | "transport" | "serves" | "canDeploy" | "clientCert">): ServerMeta {
  // A direct server always runs services whatever its column says: only a machine that connects out can be a build machine.
  return { id: s.id, name: s.name, url: s.url, transport: s.transport, serves: canRunServices(s), canDeploy: s.canDeploy, clientCertExpires: certificateEnd(s.clientCert) };
}

/** When the server last answered: a machine that connects out says it itself, the others are as the last read found them. */
const seenAt = (s: Pick<ServerSummary, "id" | "transport">): number | null => (s.transport === "relay" ? (relayStatus(s.id).lastSeen ?? lastSeen(s.id)) : lastSeen(s.id));

/** An unreadable credential cannot be used: the feed is down with the reason, and nothing asks the agent. */
const UNREADABLE = "its stored credentials cannot be read: the master key does not match the one they were saved with (remove the server and add it again)";

function startFeed(f: Fleet, s: ServerSummary): void {
  const feed = new ServerFeed({
    meta: metaOf(s),
    lastSeen: seenAt(s),
    client: () => {
      const creds = getCredentials(s.id);
      if (!creds) throw new Error("this server is no longer registered");
      if (creds.unreadable) throw new Error(UNREADABLE);
      return agentFor(creds);
    },
    onChange: (change) => {
      for (const l of f.listeners) l(change);
    },
    onSeen: (at) => markSeen(s.id, at),
  });
  f.feeds.set(s.id, feed);
  feed.start();
}

/** Makes the feeds match the registered servers: new ones start, removed ones stop, an edited one starts over. */
function sync(): Fleet {
  const f = fleet();
  const servers = listServers();
  const ids = new Set(servers.map((s) => s.id));
  for (const [id, feed] of f.feeds) {
    if (!ids.has(id)) {
      feed.stop();
      f.feeds.delete(id);
    }
  }
  for (const s of servers) {
    const known = f.feeds.get(s.id);
    const meta = metaOf(s);
    if (known && JSON.stringify(known.snapshot.server) !== JSON.stringify(meta)) {
      // How the server is reached changed (its URL, its transport): the stream is opened again.
      known.stop();
      f.feeds.delete(s.id);
    }
    if (!f.feeds.has(s.id)) startFeed(f, s);
  }
  return f;
}

/** Waits for a feed's first load, but not for ever: a server that does not answer is shown as down, not waited for. */
async function settled(feed: ServerFeed): Promise<void> {
  const { promise: patience, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, FIRST_LOAD_WAIT_MS);
  await Promise.race([feed.ready, patience]);
  clearTimeout(timer);
}

/** Starts a feed for every registered server without waiting for any: the shell calls it so the cache is warm when a page asks. */
export function startFleet(): void {
  sync();
}

/** Every server's snapshot, in the order of the servers' names. A server that has not answered yet is `loading` or `down`. */
export async function fleetSnapshots(): Promise<ServerSnapshot[]> {
  const f = sync();
  const feeds = [...f.feeds.values()];
  await Promise.all(feeds.map(settled));
  return feeds.map((feed) => feed.snapshot).sort((a, b) => a.server.name.localeCompare(b.server.name));
}

/** One server's snapshot; undefined for a server that is not registered. */
export async function fleetSnapshot(serverId: string): Promise<ServerSnapshot | undefined> {
  const feed = sync().feeds.get(serverId);
  if (!feed) return undefined;
  await settled(feed);
  return feed.snapshot;
}

/** What is known now, without waiting for a server that is still loading: for what must answer at once (the palette). */
export function peekSnapshots(): ServerSnapshot[] {
  return [...sync().feeds.values()].map((feed) => feed.snapshot).sort((a, b) => a.server.name.localeCompare(b.server.name));
}

/** Reads a server again now and returns when its snapshot has the answer: after a write the page shows its effect. */
export async function refreshServer(serverId: string, refresh: readonly Refresh[] = [{ kind: "all" }]): Promise<void> {
  await sync().feeds.get(serverId)?.refresh(refresh);
}

/** Tells the pages that show a server that something about it changed which no agent says: a handoff of a build moved on (lib/handoff.ts). */
export function announceChange(serverId: string, slices: Slice[]): void {
  for (const l of fleet().listeners) l({ serverId, slices });
}

/** Calls `listener` at every change of any snapshot; returns the function that stops it. */
export function subscribeFleet(listener: Listener): () => void {
  const { listeners } = sync();
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
