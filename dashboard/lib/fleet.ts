import "server-only";
import { attention } from "@/lib/attention";
import { summarize } from "@/lib/attention-core";
import { canRunServices } from "@/lib/machine-core";
import { projectDots, type ProjectDotStatus } from "@/lib/project-dot-core";
import type { ServerDotStatus } from "@/lib/server-dot-core";
import { serverStatus } from "@/lib/status-core";
import { visibleSnapshots } from "@/lib/visible";

/**
 * What the sidebar shows next to each server and each project, from the fleet cache: for a server whether it answers and the
 * attention model's verdict for it, for a project its worst environment. A machine that only builds is left out of what judges
 * the fleet (its dot is grey when it is away, not red).
 */
export async function fleetStatus(now: number = Date.now()): Promise<{ servers: ServerDotStatus[]; projects: ProjectDotStatus[] }> {
  const snapshots = await visibleSnapshots();
  const { items } = attention(snapshots, now);
  const servers = snapshots.map((s): ServerDotStatus => {
    const machine = !canRunServices(s.server);
    const summary = summarize(items.filter((i) => i.server.id === s.server.id));
    const view = serverStatus({ reach: s.reach, machine, attention: summary });
    return { id: s.server.id, reach: s.reach, machine, tone: view.tone, label: view.label, count: summary.count };
  });
  return { servers, projects: projectDots(snapshots.filter((s) => canRunServices(s.server)), now) };
}
