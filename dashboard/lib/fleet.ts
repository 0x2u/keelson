import "server-only";
import { attention } from "@/lib/attention";
import { summarize } from "@/lib/attention-core";
import { consoleOperations, operationText } from "@/lib/console-core";
import { canRunServices } from "@/lib/machine-core";
import { projectDots, type ProjectDotStatus } from "@/lib/project-dot-core";
import type { ServerDotStatus } from "@/lib/server-dot-core";
import { serverStatus, type StatusView } from "@/lib/status-core";
import { visibleSnapshots } from "@/lib/visible";

/** One line of what is under way, for the status line of every page. */
export interface UnderWay {
  id: string;
  text: string;
  server: string;
  view: StatusView;
  startedAt: string;
  href: string;
}

export interface FleetStatus {
  servers: ServerDotStatus[];
  projects: ProjectDotStatus[];
  alarms: { critical: number; warning: number };
  operations: UnderWay[];
}

/**
 * What the sidebar shows next to each server and each project, from the fleet cache: for a server whether it answers and the
 * attention model's verdict for it, for a project its worst environment. A machine that only builds is left out of what judges
 * the fleet (its dot is grey when it is away, not red). With it what the status line says: the alarms and what is under way.
 */
export async function fleetStatus(now: number = Date.now()): Promise<FleetStatus> {
  const snapshots = await visibleSnapshots();
  const { items } = attention(snapshots, now);
  const servers = snapshots.map((s): ServerDotStatus => {
    const machine = !canRunServices(s.server);
    const summary = summarize(items.filter((i) => i.server.id === s.server.id));
    const view = serverStatus({ reach: s.reach, machine, attention: summary });
    return { id: s.server.id, reach: s.reach, machine, tone: view.tone, label: view.label, count: summary.count };
  });
  const count = (severity: "critical" | "warning") => items.filter((i) => i.severity === severity).length;
  return {
    servers,
    projects: projectDots(snapshots.filter((s) => canRunServices(s.server)), now),
    alarms: { critical: count("critical"), warning: count("warning") },
    operations: consoleOperations(snapshots, now)
      .filter((o) => o.live)
      .slice(0, 5)
      .map((o) => ({ id: o.id, text: operationText(o), server: o.serverName, view: o.view, startedAt: o.startedAt, href: o.href })),
  };
}
