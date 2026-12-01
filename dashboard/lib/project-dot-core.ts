import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { environmentState, groupProjects } from "@/lib/projects-core";
import type { StatusView, Tone } from "@/lib/status-core";

// The sidebar's dot for a project: where its worst environment stands, in the one vocabulary of lib/status-core, from what the
// servers last said. A server that did not answer keeps its last data in its snapshot, but a project that lives only there has
// nothing to show now: grey, "Status unknown", never a stale "Live".

/** One project as /api/fleet/health reports it. */
export interface ProjectDotStatus {
  name: string;
  tone: Tone;
  label: string;
}

const SEVERITY: Record<Tone, number> = { danger: 4, warning: 3, info: 2, success: 1, muted: 0 };

/** The projects of the servers that answer, each with the state of its worst environment (alphabetical, as the Projects page lists them). */
export function projectDots(snapshots: readonly Pick<ServerSnapshot, "server" | "projects" | "reach">[], now: number = Date.now()): ProjectDotStatus[] {
  const all = groupProjects(snapshots);
  const answering = groupProjects(snapshots.filter((s) => s.reach === "up"));
  const live = new Map(answering.map((p) => [p.name, p]));
  return all.map((p) => {
    const mine = live.get(p.name);
    let worst: StatusView | null = null;
    for (const env of mine?.environments ?? []) {
      if (!env.env.enabled) continue;
      const state = environmentState(env, now);
      if (worst === null || SEVERITY[state.tone] > SEVERITY[worst.tone]) worst = { tone: state.tone, label: state.label };
    }
    return { name: p.name, tone: worst?.tone ?? "muted", label: worst?.label ?? "Status unknown" };
  });
}
