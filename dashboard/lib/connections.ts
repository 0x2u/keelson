import "server-only";
import type { ConnectionType } from "@/contract/types";
import { agentFor } from "@/lib/agent";
import { audit } from "@/lib/auth/store";
import { loadCapabilities } from "@/lib/capabilities";
import {
  connectionRows,
  foreignConnections,
  pickerData,
  refOf,
  withDashboardTypes,
  type ConnectionsPage,
  type GithubStart,
  type PickerData,
  type ServerPresence,
  type StoredConnection,
} from "@/lib/connections-core";
import { sqliteConnectionStore, type ConnectionStore } from "@/lib/connections-store";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { connectBase } from "@/lib/github-connect";
import { githubAppSummary } from "@/lib/integrations";
import { expectedFingerprint } from "@/lib/fingerprint";
import { runTargets } from "@/lib/machine-core";
import type { LibraryContext, ServerTarget } from "@/lib/ops/connections";
import { getCredentials, listServers } from "@/lib/servers";
import { clientInfo } from "@/lib/session";

/** The library in the dashboard's database. */
export const libraryStore = (): ConnectionStore => sqliteConnectionStore();

/** The registry of connection types: the agent's, with the dashboard's own (GitHub, Cloudflare) always there, even with no agent reachable. */
export async function connectionTypes(): Promise<ConnectionType[]> {
  return withDashboardTypes((await loadCapabilities())?.connection_types ?? []);
}

/**
 * The context of the operator who is signed in, for the operations on the library: every scope (the step-up of the action decides
 * what the session may do), the audit line in the dashboard's log with the client's address, an agent client per server that
 * can receive a connection. Without a registry of types (no server answers) the operations refuse every type, which says so.
 */
export async function libraryContext(): Promise<LibraryContext> {
  const { ip, actor: login } = await clientInfo();
  const actor = login ?? "dashboard";
  const servers: ServerTarget[] = [];
  for (const s of runTargets(listServers())) {
    const credentials = getCredentials(s.id);
    if (credentials && !credentials.unreadable) servers.push({ id: s.id, name: s.name, agent: agentFor(credentials, actor) });
  }
  return {
    store: libraryStore(),
    types: await connectionTypes(),
    servers,
    actor,
    scope: "config",
    audit: (e) => audit(e.event, e.detail, ip, e.actor === "dashboard" ? undefined : e.actor),
  };
}

/** Whether "Connect GitHub" can start from the connections dialog, and whether it would replace the App that exists. */
export function githubStart(): GithubStart {
  const base = connectBase();
  return { replacing: githubAppSummary() !== null, disabledReason: base.ok ? null : base.error };
}

/** What the page of connections shows: the library joined with what each server reports, from the fleet cache. */
export async function loadConnectionsPage(): Promise<ConnectionsPage> {
  const [types, snapshots] = await Promise.all([connectionTypes(), fleetSnapshots()]);
  const store = libraryStore();
  const stored = store.list();
  const registered = new Map(runTargets(listServers()).map((s) => [s.id, s]));
  const snapshotOf = new Map(snapshots.map((s) => [s.server.id, s]));
  const secretsOf = new Map<string, Record<string, string>>();

  const presences = (c: StoredConnection): ServerPresence[] =>
    c.assigned.flatMap((id): ServerPresence[] => {
      const server = registered.get(id);
      if (!server) return [];
      const snapshot = snapshotOf.get(id);
      const ref = refOf(c);
      const view = snapshot?.connections.find((v) => v.name === ref);
      const deploySecret = getCredentials(id)?.deploySecret ?? null;
      let expected: string | undefined;
      if (c.secretNames.length > 0 && deploySecret !== null) {
        const secrets = secretsOf.get(ref) ?? store.secrets(c.type, c.name);
        secretsOf.set(ref, secrets);
        expected = expectedFingerprint(deploySecret, ref, secrets);
      }
      // A server without a deploy secret cannot be written to, so what it holds cannot be compared: unknown.
      const comparable = snapshot?.reach === "up" && (deploySecret !== null || c.secretNames.length === 0);
      return [{ id, name: server.name, reachable: comparable, ...(view ? { view } : {}), ...(expected === undefined ? {} : { expected }) }];
    });

  return {
    types,
    rows: connectionRows(stored, types, presences),
    foreign: foreignConnections(stored, snapshots.filter((s) => s.reach === "up").map((s) => ({ id: s.server.id, name: s.server.name, views: s.connections }))),
    servers: [...registered.values()].map((s) => ({ id: s.id, name: s.name, reachable: snapshotOf.get(s.id)?.reach === "up" })),
    github: githubStart(),
  };
}

/** What a picker for a slot needs: the accepted types and the connections to choose from. */
export async function loadPickerData(slot: string, serverId?: string): Promise<PickerData> {
  const data = pickerData(libraryStore().list(), await connectionTypes(), slot, serverId);
  return data.types.some((t) => t.name === "github") ? { ...data, github: githubStart() } : data;
}
