import type { ServiceState } from "@/contract/types";
import { serviceHref } from "@/lib/nav-core";
import { DEFAULT_ENVIRONMENT, previewsOf, versionMatrix, type FleetProject, type ProjectEnvironment, type ServerRef } from "@/lib/projects-core";

// The page "what runs where": project × service in rows, environments in columns, each cell the version that serves there.
// A cell whose version is not the one of production is drift, and said so in words (colour is never alone). The grid itself is
// `versionMatrix` (lib/projects-core); this adds the reading of it: drift, the promotions it offers, the previews' expiry.

/** `same` as production, `differs` from it, `missing` when the service has nothing in that environment, `reference` for production itself. */
export type Drift = "reference" | "same" | "differs" | "missing";

export interface MatrixCell {
  env: string;
  drift: Drift;
  version?: string;
  state?: ServiceState;
  server?: ServerRef;
  deploymentId?: string;
}

export interface Promotable {
  /** The environment whose version is deployed, and the one that receives it. */
  from: string;
  to: string;
  fromVersion: string;
  toVersion?: string;
  server: ServerRef;
}

export interface MatrixRow {
  project: string;
  service: string;
  href: string;
  cells: MatrixCell[];
  differs: boolean;
  /** Every way to promote one of its versions to another environment, staging into production first. */
  promotions: Promotable[];
}

export interface EnvironmentMatrix {
  envs: string[];
  rows: MatrixRow[];
  /** Rows where an environment differs from production. */
  drifted: number;
}

/** The environment a row is compared with: production when the row has it, else its first. */
function referenceOf(envs: readonly string[], present: ReadonlySet<string>): string | undefined {
  return present.has(DEFAULT_ENVIRONMENT) ? DEFAULT_ENVIRONMENT : envs.find((e) => present.has(e));
}

/** The matrix of every project (or of the ones given), with drift marked against production. */
export function environmentMatrix(projects: readonly FleetProject[]): EnvironmentMatrix {
  const { envs, rows } = versionMatrix(projects);
  const out: MatrixRow[] = rows.map((row) => {
    const present = new Set(Object.keys(row.cells));
    const reference = referenceOf(envs, present);
    const base = reference === undefined ? undefined : row.cells[reference];
    const cells = envs.map((env): MatrixCell => {
      const cell = row.cells[env];
      if (!cell) return { env, drift: "missing" };
      const drift: Drift = env === reference ? "reference" : cell.version === base?.version ? "same" : "differs";
      return { env, drift, version: cell.version, state: cell.state, server: cell.server, ...(cell.deploymentId ? { deploymentId: cell.deploymentId } : {}) };
    });
    const promotions: Promotable[] = [];
    for (const from of envs) {
      for (const to of envs) {
        const a = row.cells[from];
        const b = row.cells[to];
        if (from === to || !a?.version || !b || a.version === b.version || a.server.id !== b.server.id) continue;
        promotions.push({ from, to, fromVersion: a.version, ...(b.version ? { toVersion: b.version } : {}), server: a.server });
      }
    }
    // Staging into production is the usual way, so it is the one offered first.
    promotions.sort((x, y) => Number(y.to === DEFAULT_ENVIRONMENT) - Number(x.to === DEFAULT_ENVIRONMENT) || x.from.localeCompare(y.from));
    return { project: row.project, service: row.service, href: serviceHref({ project: row.project, service: row.service, env: reference ?? DEFAULT_ENVIRONMENT }), cells, differs: row.differs || cells.some((c) => c.drift === "differs"), promotions };
  });
  return { envs, rows: out, drifted: out.filter((r) => r.differs).length };
}

/** The words that say a cell's drift, for the cell and for a screen reader. */
export const DRIFT_TEXT: Record<Drift, string> = {
  reference: "reference",
  same: "same as production",
  differs: "differs from production",
  missing: "not in this environment",
};

// --- Previews ------------------------------------------------------------------------------------------------------------------

export type ExpiryTone = "none" | "ok" | "soon" | "expired";

export interface PreviewRow {
  project: string;
  env: ProjectEnvironment;
  /** The pull request an instance was made for. */
  key?: string;
  expiry: { tone: ExpiryTone; at?: string };
}

/** A preview that expires within this long is "soon". */
export const EXPIRES_SOON_MS = 6 * 3_600_000;

export function expiryOf(expiresAt: string | undefined, now: number): PreviewRow["expiry"] {
  if (!expiresAt) return { tone: "none" };
  const left = Date.parse(expiresAt) - now;
  return { tone: left <= 0 ? "expired" : left <= EXPIRES_SOON_MS ? "soon" : "ok", at: expiresAt };
}

/** The previews of the projects, those that expire first on top. */
export function previewRows(projects: readonly FleetProject[], now: number): PreviewRow[] {
  return previewsOf(projects).map(({ project, env }) => ({ project, env, ...(env.env.key ? { key: env.env.key } : {}), expiry: expiryOf(env.env.expires_at, now) }));
}

/** The projects a page can be narrowed to: only those whose name is asked for; all when none is. */
export function narrowTo(projects: readonly FleetProject[], project: string | undefined): FleetProject[] {
  return project === undefined || project === "" ? [...projects] : projects.filter((p) => p.name === project);
}
