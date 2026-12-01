import type { DeploymentSummary, Environment, ProjectView, Ref, ServerInfo, ServiceView, System } from "@/contract/types";
import { emptySnapshot, type ServerMeta, type ServerSnapshot } from "@/lib/fleet-cache-core";

// Builders of the values of the contract with sensible defaults: a test says only what it is about.

export const NOW = Date.parse("2026-11-20T12:00:00Z");
export const MIN = 60_000;
export const HOUR = 3_600_000;
export const iso = (ms: number): string => new Date(ms).toISOString();
/** An instant this long before NOW, as the agent writes it. */
export const ago = (ms: number): string => iso(NOW - ms);

export const ref = (project = "shop", service = "web", env = "production"): Ref => ({ project, service, env });

export function deployment(over: Partial<DeploymentSummary> = {}): DeploymentSummary {
  return {
    ...ref(),
    id: "d1",
    kind: "container",
    version: "v2",
    status: "succeeded",
    trigger: "manual",
    created_at: ago(10 * MIN),
    started_at: ago(10 * MIN),
    finished_at: ago(9 * MIN),
    ...over,
  };
}

export function service(over: Partial<ServiceView> = {}): ServiceView {
  return {
    ...ref(),
    kind: "container",
    enabled: true,
    state: "live",
    version: "v2",
    hosts: [],
    uses: [],
    stale: [],
    triggers: { manual: true, push: false, push_branches: [], push_paths: [], pull_request: false },
    last_deployment: deployment({ project: over.project ?? "shop", service: over.service ?? "web", env: over.env ?? "production" }),
    ...over,
  };
}

export function environment(over: Partial<Environment> = {}): Environment {
  return { name: "production", kind: "declared", enabled: true, services: ["web"], hosts: [], state: "live", ...over };
}

export function project(over: Partial<ProjectView> = {}): ProjectView {
  return {
    name: "shop",
    enabled: true,
    environments: [environment()],
    services: [service()],
    routes: [],
    secrets: [],
    volumes: [],
    uses: [],
    hash: "h1",
    applied_hash: "h1",
    modified_at: ago(HOUR),
    issues: [],
    ...over,
  };
}

export function system(over: Partial<System["host"]> = {}, rest: Partial<System> = {}): System {
  const GIB = 1024 ** 3;
  return {
    time: iso(NOW),
    host: {
      cpus: 2,
      load: { one: 0.3, five: 0.3, fifteen: 0.3 },
      memory: { total: 4 * GIB, available: 3 * GIB, swap_total: 0, swap_free: 0 },
      disk: { path: "/", total: 100 * GIB, free: 60 * GIB },
      ...over,
    },
    engine: { name: "vps", version: "27", os: "Debian", cpus: 2, mem_total: 4 * GIB, root_dir: "/var/lib/docker", containers: 1, running: 1, images: 1 },
    build: { parallel: 1, queue_capacity: 8, running: 0, queued: 0, limits: { memory_bytes: 0, cpus: 0, timeout_seconds: 3600, max_source_bytes: 0, source_hosts: [], host_network: false, keep_images: 3 } },
    storage: { retention: { deployments: 50, logs_seconds: 0, artifacts_seconds: 0, stats_seconds: 0 }, database_bytes: 0, tables: [], artifacts_bytes: 0 },
    ...rest,
  };
}

export function info(over: Partial<ServerInfo> = {}): ServerInfo {
  return { name: "vps-1", version: "2.0.0", api: "v2", schema: 1, read_only: false, started_at: ago(HOUR), config_hash: "c1", labels: {}, last_event_seq: 0, ...over };
}

export function meta(over: Partial<ServerMeta> = {}): ServerMeta {
  return { id: "s1", name: "vps-1", url: "https://vps-1:8443", transport: "direct", serves: true, canDeploy: true, ...over };
}

/** A server that answered, with these projects (and the system of a healthy machine unless said otherwise). */
export function snapshot(over: Partial<ServerSnapshot> = {}): ServerSnapshot {
  return {
    ...emptySnapshot(meta(over.server), NOW),
    reach: "up",
    info: info(),
    system: system(),
    projects: [project()],
    deployments: [],
    ...over,
  };
}
