import { StatusDot } from "@/components/ui/badge";
import { PillLinks } from "@/components/ui/tabs";
import { worstState, type FleetProject } from "@/lib/projects-core";
import { serviceStatus } from "@/lib/status-core";

/**
 * A project held by several servers has one file and one set of environments on each: the page shows one copy at a time,
 * chosen by `?server=` (the header's tabs keep it). Each server's dot is the state of what it runs of the project.
 */
export function ServerPicker({ project, current, hrefOf }: { project: FleetProject; current: string; hrefOf: (serverId: string) => string }) {
  if (project.placements.length < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-medium text-faint">Shown from</span>
      <PillLinks
        label="Server holding this project"
        items={project.placements.map((pl) => {
          const view = serviceStatus(worstState(pl.project.services.map((s) => s.state)));
          return { href: hrefOf(pl.server.id), label: pl.server.name, active: pl.server.id === current, dot: pl.project.services.length > 0 ? <StatusDot tone={view.tone} label={view.label} /> : undefined };
        })}
      />
    </div>
  );
}
