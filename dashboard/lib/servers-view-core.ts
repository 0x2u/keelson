import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { servicesOf } from "@/lib/fleet-cache-core";
import { serverServices } from "@/lib/server-containers-core";
import { agentUpdate, offersUpdate } from "@/lib/agent-binaries-core";
import type { AttentionItem, Summary } from "@/lib/attention-core";
import { itemsOf, summarize } from "@/lib/attention-core";
import { loadTone, usageTone } from "@/lib/health-core";
import { canRunServices } from "@/lib/machine-core";
import { serverStatus, type Reach, type Tone } from "@/lib/status-core";

// What the Servers page lists, per server, derived from the fleet cache's snapshots. Pure: the page lays it out. A part the
// agent did not answer is `undefined` here ("can't tell"), never zero: an empty count would claim there is nothing.

export interface ServerRow {
  id: string;
  name: string;
  url: string;
  /** The server connects out to this dashboard: the list says so instead of showing an address. */
  relay: boolean;
  /** A server that does not serve traffic (a computer that connects out and runs no services): off is not an incident, and it is updated on the machine itself. */
  machine: boolean;
  reach: Reach;
  /** Why the agent did not answer. */
  reason?: string;
  /** When the dashboard last had an answer from it (ms), or null if never. */
  lastSeen: number | null;
  version?: string;
  /** The dashboard carries an agent that is newer than the one running, or that differs in a way with no order (a hash). */
  updateAvailable: boolean;
  /** The agent runs a newer version than the one this dashboard carries: update the dashboard first, no downgrade is offered. */
  newerThanDashboard: boolean;
  /** The agent has no engine to act with: every write is refused. */
  readOnly: boolean;
  /** How many services are declared on it, across projects and environments. */
  services?: number;
  /** What Docker runs on the host, services of Keelson or not. */
  containers?: { running: number; total: number };
  /** The verdict the attention model gives this server (it also says "unreachable"). */
  verdict: Summary;
  /** How many of its services are down: the list says so under the state, nothing more. */
  servicesDown?: number;
  /** `trigger` and `status` tell a roll back from a deploy; the column has no room for the version, so the badge says plain "Rolled back". */
  lastDeployment?: { id: string; project: string; service: string; env: string; status: string; trigger: string; waitingFor?: string; at: string } | null;
  disk?: { free: number; total: number; tone: Tone };
  /** Memory in use (what is not available to a new process), whole percent, with the same tone as the server's verdict. */
  memory?: { used: number; total: number; percent: number; tone: Tone };
  /** The 1-minute load per CPU (two decimals), with the same tone as the server's verdict. */
  load?: { one: number; cpus: number; perCpu: number; tone: Tone };
  /** Builds under way and waiting, of the capacity the server has for them. */
  build?: { running: number; queued: number; parallel: number };
}

/** The memory of a host as the list shows it; undefined when the agent does not report it. */
export function memoryOf(memory: { total: number; available: number } | undefined): ServerRow["memory"] {
  if (!memory || memory.total <= 0) return undefined;
  const used = Math.max(0, memory.total - memory.available);
  return { used, total: memory.total, percent: Math.min(100, Math.round((used / memory.total) * 100)), tone: usageTone(used, memory.total) };
}

/** The load of a host per CPU; undefined when the agent does not report it or the CPU count is unknown. */
export function loadOf(load: { one: number } | undefined, cpus: number): ServerRow["load"] {
  if (!load || cpus <= 0) return undefined;
  return { one: load.one, cpus, perCpu: Math.round((load.one / cpus) * 100) / 100, tone: loadTone(load.one, cpus) };
}

const RANK: Record<Tone, number> = { danger: 3, warning: 2, info: 1, muted: 0, success: 0 };

/** The rows of the Servers page: servers that need a look first (unreachable, then by how bad), then by name. */
export function serverRows(snapshots: readonly ServerSnapshot[], items: readonly AttentionItem[], bundledVersion: string | null): ServerRow[] {
  const rows = snapshots.map((s): ServerRow => {
    const up = s.reach === "up";
    const host = up ? s.system?.host : undefined;
    const memory = memoryOf(host?.memory);
    const load = loadOf(host?.load, host?.cpus ?? 0);
    const mine = itemsOf(items, s.server.id);
    const relay = s.server.transport === "relay";
    const machine = !canRunServices(s.server);
    // A server that does not serve traffic is not an incident when it is off: it is Offline, below the servers that need a look.
    // A server that connects out and runs services is one when it is not connected, like a direct server that does not answer.
    const status = serverStatus({ reach: s.reach, machine });
    const summary: Summary = up ? summarize(mine) : { tone: status.tone, label: status.label, count: machine || s.reach === "loading" ? 0 : Math.max(1, mine.length) };
    const last = s.deployments[0];
    const version = s.info?.version;
    const disk = host?.disk;
    const build = up ? s.system?.build : undefined;
    return {
      id: s.server.id,
      name: s.server.name,
      url: s.server.url,
      relay,
      machine,
      reach: s.reach,
      ...(s.error === undefined ? {} : { reason: s.error }),
      lastSeen: s.lastSeen,
      ...(version === undefined ? {} : { version }),
      // A server that does not serve traffic is updated on the machine itself, not through the dashboard.
      updateAvailable: !machine && version !== undefined && offersUpdate(agentUpdate(version, bundledVersion)),
      newerThanDashboard: !machine && version !== undefined && agentUpdate(version, bundledVersion) === "newer",
      readOnly: s.info?.read_only === true,
      ...(up ? { services: serverServices(s.projects).length } : {}),
      ...(up && s.system?.engine ? { containers: { running: s.system.engine.running, total: s.system.engine.containers } } : {}),
      verdict: summary,
      ...(up ? { servicesDown: servicesOf(s).filter((v) => v.state === "down").length } : {}),
      ...(up
        ? { lastDeployment: last ? { id: last.id, project: last.project, service: last.service, env: last.env, status: last.status, trigger: last.trigger, ...(last.waiting_for ? { waitingFor: last.waiting_for } : {}), at: last.started_at ?? last.created_at } : null }
        : {}),
      ...(disk ? { disk: { free: disk.free, total: disk.total, tone: usageTone(disk.total - disk.free, disk.total) } } : {}),
      ...(memory ? { memory } : {}),
      ...(load ? { load } : {}),
      ...(build ? { build: { running: build.running, queued: build.queued, parallel: build.parallel } } : {}),
    };
  });
  return rows.sort((a, b) => RANK[b.verdict.tone] - RANK[a.verdict.tone] || b.verdict.count - a.verdict.count || a.name.localeCompare(b.name));
}
