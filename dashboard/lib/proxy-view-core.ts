import type { Capability, ProxyRoute, ProxyView, RouteKind } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { CAPABILITY_STATES, PROXY_STATES, type StatusView } from "@/lib/status-core";

// The reverse proxy of one server as its Proxy page tells it: whether what answers is what the agent generates, where each
// host goes, and which services have no route.

export interface SyncView {
  /** Absent when the live configuration could not be read: it is neither in sync nor out of it. */
  status?: StatusView;
  /** What to tell the operator about it; absent when the live configuration is the generated one. */
  note?: string;
}

/**
 * Whether the live configuration is the generated one. `in_sync` is absent when the agent could not read the live
 * configuration (`live_error` says why): that is not "out of sync", it is not known, and the page says so.
 */
export function syncView(proxy: Pick<ProxyView, "in_sync" | "live_error">): SyncView {
  if (proxy.in_sync === true) return { status: PROXY_STATES.inSync };
  if (proxy.in_sync === false) return { status: PROXY_STATES.drift, note: "The proxy answers with a configuration other than the one the agent generates from the projects' files. The generated one is below." };
  return { note: proxy.live_error ? `The live configuration could not be read: ${proxy.live_error}` : "The live configuration could not be read." };
}

const KIND_LABELS: Record<RouteKind, string> = { service: "Service", files: "Files", redirect: "Redirect", upstream: "Upstream" };

export interface RouteRow {
  key: string;
  kind: string;
  hosts: string[];
  /** Where the traffic goes: the service when the route is to one, the address otherwise. */
  target: string;
  /** The reference of the service the route serves, when it serves one. */
  service?: ProxyRoute["service"];
  version?: string;
  running: StatusView;
  /** A password is asked for. */
  protected?: boolean;
  /** Why a protected route lets nobody in. */
  closed?: string;
}

/** One row per route, in the order of the proxy's configuration; the key is the host list and the target, which a route is identified by. */
export function routeRows(proxy: Pick<ProxyView, "routes">): RouteRow[] {
  return proxy.routes.map((r) => ({
    key: `${r.hosts.join(",")}→${r.service ? refKey(r.service) : r.target}`,
    kind: KIND_LABELS[r.kind],
    hosts: r.hosts,
    target: r.target,
    ...(r.service ? { service: r.service } : {}),
    ...(r.version ? { version: r.version } : {}),
    ...(r.protected ? { protected: true } : {}),
    ...(r.closed ? { closed: r.closed } : {}),
    running: r.closed ? PROXY_STATES.routeClosed : r.running ? PROXY_STATES.routeRunning : PROXY_STATES.routeDown,
  }));
}

/** How many routes do not run: what the heading of the table says first. */
export const routesDown = (proxy: Pick<ProxyView, "routes">): number => proxy.routes.filter((r) => !r.running).length;

/** How many routes answer nobody because their password protection could not be set up. */
export const routesClosed = (proxy: Pick<ProxyView, "routes">): number => proxy.routes.filter((r) => r.closed).length;

/**
 * Where the platform stands on DNS records for routes. The registry names it as a reserved capability of the route family;
 * until the agent lists it as implemented the page says "Planned", which is also what it says when the registry has no entry.
 */
export function routeDns(capabilities: readonly Capability[] | undefined): StatusView {
  const entry = capabilities?.find((c) => c.family === "route_feature" && /dns/i.test(c.name));
  return CAPABILITY_STATES[entry?.state ?? "R"];
}
