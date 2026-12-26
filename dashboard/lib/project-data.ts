import "server-only";
import type { Capability, ConfigDocument, ConfigVersion, Deployment, DeploymentSummary, ReviewItem, SecretInfo } from "@/contract/types";
import { mayRole } from "@/lib/accounts-core";
import { agentFor, all, type AgentClient } from "@/lib/agent";
import { isNotFound } from "@/lib/agent-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { pickPlacement } from "@/lib/project-view-core";
import { groupProjects, type FleetProject, type Placement, type ProjectEnvironment } from "@/lib/projects-core";
import { getCredentials } from "@/lib/servers";
import { currentAccount } from "@/lib/session";
import { visibleSnapshots } from "@/lib/visible";

// The reads of the project, service and deployment pages. What the fleet cache holds (projects, services, the latest
// deployments, connections) comes from it; what it does not (a file, its history, a service's deployments and secrets, the
// registry) is read from the one agent that holds the thing. A read that fails leaves its part empty: the page says so, it
// does not fall over.

export interface FleetView {
  snapshots: ServerSnapshot[];
  projects: FleetProject[];
  /** Servers that did not answer, with why: what they last said is still shown. */
  unanswered: { id: string; name: string; reason?: string }[];
}

export async function loadFleet(): Promise<FleetView> {
  const snapshots = await visibleSnapshots();
  return {
    snapshots,
    projects: groupProjects(snapshots),
    unanswered: snapshots.filter((s) => s.reach === "down").map((s) => ({ id: s.server.id, name: s.server.name, ...(s.error ? { reason: s.error } : {}) })),
  };
}

/** The client for a registered server; undefined for one that is not, or whose credentials cannot be read. */
export function clientOf(serverId: string): AgentClient | undefined {
  const creds = getCredentials(serverId);
  return creds && !creds.unreadable ? agentFor(creds) : undefined;
}

/** Runs a read and answers undefined when the agent has no such thing; any other failure is the page's to show. */
export async function orMissing<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (err) {
    if (isNotFound(err)) return undefined;
    throw err;
  }
}

/** A read whose failure only empties its part of the page. */
export async function orFallback<T>(read: Promise<T>, fallback: T): Promise<T> {
  try {
    return await read;
  } catch {
    return fallback;
  }
}

export const snapshotOf = (fleet: FleetView, serverId: string): ServerSnapshot | undefined => fleet.snapshots.find((s) => s.server.id === serverId);

// --- A project's file ---------------------------------------------------------------------------------------------------------

export interface ProjectFile {
  doc: ConfigDocument;
  versions: ConfigVersion[];
}

export async function loadProjectFile(serverId: string, project: string): Promise<ProjectFile | undefined> {
  const client = clientOf(serverId);
  if (!client) return undefined;
  const [doc, versions] = await Promise.all([
    orMissing(client.get("GET /v2/projects/{project}/config", { params: { project }, fresh: true })),
    orFallback(client.get("GET /v2/projects/{project}/config/versions", { params: { project }, query: { limit: 50 } }).then((p) => p.items), []),
  ]);
  return doc ? { doc, versions } : undefined;
}

/** What a review of the project's setup finds; undefined when the server could not say (an agent from before it, or no answer). */
export async function loadProjectReview(serverId: string, project: string): Promise<ReviewItem[] | undefined> {
  const client = clientOf(serverId);
  if (!client) return undefined;
  return orFallback(client.get("GET /v2/projects/{project}/review", { params: { project }, fresh: true }).then((r): ReviewItem[] | undefined => r.items), undefined);
}

// --- A project's secrets and the registry ------------------------------------------------------------------------------------

/** Every secret of the server (names, scopes, dates), narrowed to the ones that concern the project or the whole server. */
export async function loadSecrets(serverId: string, project: string): Promise<SecretInfo[]> {
  const client = clientOf(serverId);
  if (!client) return [];
  const infos = await orFallback(all(client, "GET /v2/secrets", {}), []);
  return infos.filter((i) => i.scope === "server" || i.scope.includes(`:${project}/`) || i.scope === `project:${project}`);
}

export async function loadCapabilities(serverId: string): Promise<Capability[]> {
  const client = clientOf(serverId);
  if (!client) return [];
  return orFallback(client.get("GET /v2/capabilities", {}).then((c) => c.capabilities), []);
}

// --- A service -----------------------------------------------------------------------------------------------------------------

/** The deployments of one service, newest first. */
export async function loadServiceDeployments(serverId: string, ref: { project: string; service: string; env: string }, limit = 25): Promise<DeploymentSummary[]> {
  const client = clientOf(serverId);
  if (!client) return [];
  return orFallback(client.get("GET /v2/deployments", { query: { ...ref, limit } }).then((p) => p.items), []);
}

/** The environment of a project by name, on the server that holds it (the one asked for when it holds it, else the first). */
export function findEnvironment(p: FleetProject, env: string, serverId?: string): ProjectEnvironment | undefined {
  const named = p.environments.filter((e) => e.env.name === env);
  return named.find((e) => e.server.id === serverId) ?? named[0];
}

// --- A deployment --------------------------------------------------------------------------------------------------------------

export interface DeploymentLocation {
  serverId: string;
  serverName: string;
  canDeploy: boolean;
  deployment: Deployment;
}

/**
 * Finds a deployment by its id on the servers: the one that listed it among its latest first, then the others in turn.
 * Ids are the agent's own, so an id names a deployment on one server; `hint` (the `?server=` of a link) goes first.
 */
export async function locateDeployment(id: string, snapshots: readonly ServerSnapshot[], hint?: string): Promise<DeploymentLocation | undefined> {
  const listed = snapshots.find((s) => s.deployments.some((d) => d.id === id));
  const order = [hint, listed?.server.id, ...snapshots.filter((s) => s.reach === "up" && s.server.serves).map((s) => s.server.id)].filter((x): x is string => x !== undefined);
  for (const serverId of [...new Set(order)]) {
    const snapshot = snapshots.find((s) => s.server.id === serverId);
    const client = clientOf(serverId);
    if (!snapshot || !client) continue;
    const deployment = await orMissing(client.get("GET /v2/deployments/{id}", { params: { id }, fresh: true }));
    if (deployment) return { serverId, serverName: snapshot.server.name, canDeploy: snapshot.server.canDeploy, deployment };
  }
  return undefined;
}

// --- A project's page ------------------------------------------------------------------------------------------------------

export interface ProjectContext {
  fleet: FleetView;
  project: FleetProject;
  placement: Placement;
  snapshot: ServerSnapshot;
  canDeploy: boolean;
  /** Whether the project's file and its secrets are the account's to change: an admin, on a server that takes writes. */
  canEdit: boolean;
  /** The account's half of that, for a page that shows another copy of the project. */
  canEditFiles: boolean;
}

/** The project by name, on the server asked for (`?server=`) or the first that holds it; else the fleet, to say which servers did not answer. */
export async function loadProjectContext(name: string, serverId?: string): Promise<ProjectContext | { missing: FleetView }> {
  const [fleet, account] = await Promise.all([loadFleet(), currentAccount()]);
  const project = fleet.projects.find((p) => p.name === name);
  const placement = project && pickPlacement(project, serverId);
  const snapshot = placement && snapshotOf(fleet, placement.server.id);
  if (!project || !placement || !snapshot) return { missing: fleet };
  const canEditFiles = account !== null && mayRole(account, "admin");
  return { fleet, project, placement, snapshot, canEditFiles, canDeploy: snapshot.server.canDeploy, canEdit: snapshot.server.canDeploy && canEditFiles };
}
