"use server";

import { isLocalDestination } from "@/lib/database-view-core";
import { serverTabHref } from "@/lib/nav-core";
import { localBackups, offsitePlan } from "@/lib/offsite-core";
import { runOp } from "@/lib/ops/action";
import { patchConfig } from "@/lib/ops/config";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { ok } from "@/lib/ops/result";
import { patchServerConfig } from "@/lib/ops/server-config";
import { projectDocument } from "@/lib/project-pipeline-data";
import { serverBackups, serverSnapshot } from "@/lib/server-data";
import { requireSession } from "@/lib/session";
import { isMap } from "@/lib/stage-edit-core";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";
import { serverDocument } from "@/lib/volume-backup-data";

export interface OffsiteOutcome {
  /** How many databases had their backups on the server only. */
  databases: number;
  /** The files that could not be changed, and why. */
  failed: string[];
}

/** Also sends to a bucket every backup of a server that stays on its disk, and makes the bucket a default of the databases to come. */
export async function sendBackupsAction(serverId: string, connection: string): Promise<ActionOutcome<OffsiteOutcome>> {
  await requireSession();
  // Where the backups of the server itself go says which directory the agent uses when no file names one.
  const [server, snapshot, { data: own }] = await Promise.all([serverDocument(serverId), serverSnapshot(serverId), serverBackups(serverId)]);
  if (!server || snapshot.reach !== "up") return refusal("The server's file could not be read.", "unreachable");
  const connections = isMap(server.doc) ? server.doc.connections : undefined;
  if (!connection.startsWith("s3/") || !isMap(connections) || !Object.hasOwn(connections, connection)) return refusal(`${connection} is not a bucket this server holds. Assign it to the server first.`, "invalid");

  const databases = localBackups(snapshot.projects.flatMap((p) => p.services));
  const names = [...new Set(databases.map((d) => d.project))];
  const files = new Map(await Promise.all(names.map(async (name) => [name, await projectDocument(serverId, name)] as const)));
  const failed = names.filter((name) => !files.get(name)).map((name) => `${name}: its file could not be read`);
  const plan = offsitePlan(
    server.doc,
    new Map([...files].map(([name, file]) => [name, file?.doc])),
    databases.filter((d) => files.get(d.project)),
    connection,
    own?.destinations.find(isLocalDestination)?.slice("local:".length),
  );
  const all = [...plan.server, ...plan.projects.flatMap((p) => p.ops)];
  if (all.length === 0) return failed.length > 0 ? refusal(failed.join(". ")) : { ok: true, value: { databases: 0, failed: [] } };

  const locked = await stepUpError(stepUp.configEdit(all), `send the backups of ${snapshot.server.name} to ${connection}`);
  if (locked) return refusal(locked);
  return runOp(
    serverId,
    async (ctx) => {
      const comment = `backups also go to ${connection}`;
      if (plan.server.length > 0) {
        const r = await patchServerConfig(ctx, { ops: plan.server, baseHash: server.hash, comment });
        if (!r.ok) failed.push(`the server's file: ${r.error.message}`);
      }
      for (const { project, ops } of plan.projects) {
        const r = await patchConfig(ctx, { project, ops, baseHash: files.get(project)?.hash ?? "", comment });
        if (!r.ok) failed.push(`${project}: ${r.error.message}`);
      }
      return ok({ databases: databases.length, failed });
    },
    { paths: [serverTabHref(serverId, "databases")] },
  );
}
