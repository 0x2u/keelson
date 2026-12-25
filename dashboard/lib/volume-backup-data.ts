import "server-only";
import type { ProjectView } from "@/contract/types";
import { databaseRows, isLocalDestination } from "@/lib/database-view-core";
import { loadCapabilities } from "@/lib/project-data";
import { projectDocument } from "@/lib/project-pipeline-data";
import { backupTargetOf, canBackUpVolumes, type BackupTarget, type VolumeBackupSupport } from "@/lib/volume-backup-core";

/**
 * The key and destinations the server's backups already use, read from the file of a project that has a database with a key
 * (the agent reports how many keys, never which), one that leaves the server first.
 */
async function knownTarget(serverId: string, projects: readonly ProjectView[]): Promise<BackupTarget | undefined> {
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
