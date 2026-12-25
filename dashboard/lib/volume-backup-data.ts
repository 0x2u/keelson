import "server-only";
import type { ProjectView } from "@/contract/types";
import { parse } from "yaml";
import { databaseRows, isLocalDestination } from "@/lib/database-view-core";
import { loadCapabilities } from "@/lib/project-data";
import { projectDocument } from "@/lib/project-pipeline-data";
import { serverConfigFile } from "@/lib/server-config-data";
import type { BackupTarget } from "@/lib/service-edit-core";
import { backupDefaults, backupTargetOf, canBackUpVolumes, type VolumeBackupSupport } from "@/lib/volume-backup-core";

/** The server's file as plain data with its hash; undefined when it cannot be read. */
export async function serverDocument(serverId: string): Promise<{ hash: string; doc: unknown } | undefined> {
  const { data } = await serverConfigFile(serverId);
  if (!data) return undefined;
  try {
    return { hash: data.hash, doc: parse(data.content) };
  } catch {
    return undefined;
  }
}

/**
 * What a new backup on this server can use without asking: the server's own key (`platform.backups`, then nothing is
 * written), else the key and destinations its backups already use, read from the file of a project that has a database with
 * a key (the agent reports how many keys, never which), one that leaves the server first.
 */
export async function knownTarget(serverId: string, projects: readonly ProjectView[]): Promise<BackupTarget | undefined> {
  if (backupDefaults((await serverDocument(serverId))?.doc).recipients.length > 0) return { recipients: [], destinations: [] };
  const offsite = (destinations: readonly string[]) => Number(destinations.some((d) => !isLocalDestination(d)));
  const rows = databaseRows(projects)
    .filter((r) => (r.database.backups?.recipients ?? 0) > 0)
    .sort((a, b) => offsite(b.database.backups?.destinations ?? []) - offsite(a.database.backups?.destinations ?? []));
  for (const row of rows) {
    const file = await projectDocument(serverId, row.ref.project);
    const target = file && backupTargetOf(file.doc, row.ref.service, row.ref.env);
    if (target) return target;
  }
  return undefined;
}

export async function volumeBackupSupport(serverId: string, projects: readonly ProjectView[]): Promise<VolumeBackupSupport> {
  if (!canBackUpVolumes(await loadCapabilities(serverId))) return { supported: false };
  const target = await knownTarget(serverId, projects);
  return target ? { supported: true, target } : { supported: true };
}
