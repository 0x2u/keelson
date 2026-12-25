import type { Capability } from "@/contract/types";
import { DEFAULT_BACKUP_SCHEDULE, serviceNames } from "@/lib/service-edit-core";
import { isMap, list, text, type Raw } from "@/lib/stage-edit-core";

// The backups of an application's volume: which volumes of a project nothing backs up, and the `volume` database service
// that does, written like the backups the server's file already describe. Pure.

/** Whether the agent saves the files of a volume (and restores them, and SQLite files, in place). An older one does neither. */
export const canBackUpVolumes = (capabilities: readonly Capability[]): boolean => capabilities.some((c) => c.family === "engine" && c.name === "volume" && c.state === "I");

/** Who can read a backup and where it goes. No destination: the agent's default directory on the server. */
export interface BackupTarget {
  recipients: string[];
  destinations: Raw[];
}

/** What a server can do for a volume, and the key and destinations its other backups use when it has any. */
export interface VolumeBackupSupport {
  supported: boolean;
  target?: BackupTarget;
}

/** A service as one environment sees it: its patch over it, the `run` and `backups` mappings merged key by key. */
function inEnvironment(doc: unknown, service: string, env: string): Raw {
  if (!isMap(doc) || !isMap(doc.services)) return {};
  const base = doc.services[service];
  const environment = isMap(doc.environments) ? doc.environments[env] : undefined;
  const patch = isMap(environment) && isMap(environment.services) ? environment.services[service] : undefined;
  if (!isMap(base)) return {};
  if (!isMap(patch)) return base;
  const out: Raw = { ...base, ...patch };
  for (const key of ["run", "backups"]) {
    const [a, b] = [base[key], patch[key]];
    if (isMap(a) && isMap(b)) out[key] = { ...a, ...b };
  }
  return out;
}

/** The key and destinations of a database's backups, as the file writes them; undefined without a key, since a backup needs one. */
export function backupTargetOf(doc: unknown, service: string, env: string): BackupTarget | undefined {
  const backups = inEnvironment(doc, service, env).backups;
  if (!isMap(backups)) return undefined;
  const recipients = list(backups.recipients);
  if (recipients.length === 0) return undefined;
  return { recipients, destinations: Array.isArray(backups.destinations) ? backups.destinations.filter(isMap) : [] };
}

/** The named volumes a container service mounts in an environment that no `volume` database of the project saves. */
export function unbackedVolumes(doc: unknown, service: string, env: string): string[] {
  if (!isMap(doc) || !isMap(doc.resources) || !isMap(doc.resources.volumes)) return [];
  const raw = inEnvironment(doc, service, env);
  if (raw.kind !== "container" || !isMap(raw.run)) return [];
  const declared = doc.resources.volumes;
  const saved = new Set(
    serviceNames(doc, "database")
      .map((name) => inEnvironment(doc, name, env))
      .filter((db) => db.engine === "volume")
      .map((db) => text(db.volume)),
  );
  // A mount is `source:/path[:ro]`; a source that is not a declared volume is a directory of the server.
  const mounted = list(raw.run.volumes).map((m) => m.split(":")[0]);
  return [...new Set(mounted)].filter((name) => Object.hasOwn(declared, name) && !saved.has(name));
}

const DATABASE_SERVERS = /(^|\/)(postgres(ql)?|postgis|pgvector|timescaledb(-ha)?|mysql(-server)?|mariadb|percona(-server)?|mongo(db)?)([:@].*)?$/;

/** Whether a container runs a database server, by its image: a copy of the files it is writing is no backup of its data. */
export function runsDatabaseServer(doc: unknown, service: string, env: string): boolean {
  return DATABASE_SERVERS.test(text(inEnvironment(doc, service, env).image));
}

/** A free service name for the database of a volume: `data-files`, then `data-files-2`. */
export function volumeDatabaseName(doc: unknown, volume: string): string {
  const taken = new Set(serviceNames(doc));
  const base = `${volume}-files`;
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  return name;
}

/** The service as the file writes it under `services.<name>`: the volume's files, saved every night. */
export function volumeDatabase(volume: string, target: BackupTarget) {
  return {
    kind: "database",
    engine: "volume",
    volume,
    backups: { schedule: DEFAULT_BACKUP_SCHEDULE, recipients: target.recipients, ...(target.destinations.length > 0 ? { destinations: target.destinations as Record<string, string>[] } : {}) },
  } as const;
}
