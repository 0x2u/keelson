import type { Observed, ProjectView, Ref, ServiceKind, ServiceView } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { serverHref } from "@/lib/nav-core";

// What stays up on one server, as its Services page tells it: the services the projects' files place here, and the containers
// Docker holds that no file declares (observed). Pure: the snapshot is read by the page.

/** The page of one container of a server. `name` is a service's reference ("project/service@env") or an observed container's name. */
export const containerHref = (serverId: string, name: string): string => `${serverHref(serverId)}/containers/${encodeURIComponent(name)}`;

/** The kinds of service that keep a container: only these have logs and live readings to read. A job's container lives for one run. */
export const KEEPS_A_CONTAINER: readonly ServiceKind[] = ["container", "database"];

export const keepsAContainer = (kind: ServiceKind): boolean => KEEPS_A_CONTAINER.includes(kind);

const KIND_LABELS: Record<ServiceKind, string> = { container: "Container", static: "Static site", files: "Files", job: "Job", database: "Database" };

export const kindLabel = (kind: ServiceKind): string => KIND_LABELS[kind];

/** The services of the server that stay up, in a stable order: project, service, then environment. A job runs and ends: the Jobs page has it. */
export function serverServices(projects: readonly ProjectView[]): ServiceView[] {
  return projects
    .flatMap((p) => p.services)
    .filter((s) => s.kind !== "job")
    .sort((a, b) => a.project.localeCompare(b.project) || a.service.localeCompare(b.service) || a.env.localeCompare(b.env));
}

/** A reference spelled as a person reads it: the environment is only named when it is not the production one. */
export const serviceTitle = (r: Ref): string => `${r.project}/${r.service}${r.env === "production" ? "" : `@${r.env}`}`;

export type Container = { kind: "service"; service: ServiceView } | { kind: "observed"; observed: Observed };

/** What `name` (a page's parameter, already decoded) designates on this server, or null. A service wins over an observed container of the same name. */
export function findContainer(snapshot: { projects: readonly ProjectView[]; observed: readonly Observed[] }, name: string): Container | null {
  const service = snapshot.projects.flatMap((p) => p.services).find((s) => refKey(s) === name);
  if (service) return { kind: "service", service };
  const observed = snapshot.observed.find((o) => o.container === name);
  return observed ? { kind: "observed", observed } : null;
}
