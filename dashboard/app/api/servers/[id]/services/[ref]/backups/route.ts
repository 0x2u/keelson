import { ANY_PROJECT, maySee } from "@/lib/accounts-core";
import { parseRef } from "@/lib/agent-core";
import { findDatabase, type DatabaseFacts } from "@/lib/database-view-core";
import { loadCapabilities } from "@/lib/project-data";
import { databaseBackups, restoreTests } from "@/lib/service-data";
import { sessionAccount } from "@/lib/session";
import { visibleSnapshot } from "@/lib/visible";
import { canBackUpVolumes } from "@/lib/volume-backup-core";

export const dynamic = "force-dynamic";

const answer = (body: DatabaseFacts | { error: string }, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** The backups of a database and its last restore test; `ref` is "project/service@env", one escaped segment. A route and not an action: a destination that is slow holds back no other press. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; ref: string }> }) {
  const account = await sessionAccount({ role: "read", project: ANY_PROJECT });
  if (!account) return answer({ error: "unauthorized" }, 401);
  const { id, ref: name } = await params;
  const ref = parseRef(name);
  const snapshot = ref && maySee(account, ref.project) ? await visibleSnapshot(id) : undefined;
  if (!ref || !snapshot) return answer({ error: "not found" }, 404);
  if (snapshot.reach !== "up") return answer({ error: `${snapshot.server.name} does not answer.` }, 502);
  const info = findDatabase(snapshot.projects, ref)?.database;
  if (!info) return answer({ error: "not found" }, 404);
  const [backups, tests, capabilities] = await Promise.all([info.backups ? databaseBackups(id, ref) : { data: [], error: undefined }, restoreTests(id, ref), info.engine === "sqlite" ? loadCapabilities(id) : []]);
  return answer({
    info,
    backups: backups.data ?? [],
    ...(backups.error !== undefined ? { error: backups.error } : {}),
    ...(tests.data?.[0] ? { lastTest: tests.data[0] } : {}),
    // An agent from before volume backups restores a SQLite file by hand only.
    restorable: info.engine !== "sqlite" || canBackUpVolumes(capabilities),
  });
}
