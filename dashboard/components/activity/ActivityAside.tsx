import { Panel, PanelRow } from "@/components/kit/panels";
import { StatusDot } from "@/components/ui/badge";
import { RelativeTime } from "@/components/ui/time";
import type { ActivityEvent, ActivityFilter } from "@/lib/activity-core";
import { consoleUnits, nameOf } from "@/lib/console-core";
import { visibleSnapshots } from "@/lib/visible";

/** The next runs that are listed. */
const NEXT = 8;

/** Beside the feed: what in it did not work, which a long list hides, and what will run next, which it cannot say. */
export async function ActivityAside({ filter, failures }: { filter: ActivityFilter; failures: readonly ActivityEvent[] }) {
  const next = consoleUnits(await visibleSnapshots(), [], false)
    .filter((u) => u.reachable && (filter.server ?? u.serverId) === u.serverId && (filter.project ?? u.ref.project) === u.ref.project && (filter.service ?? u.ref.service) === u.ref.service)
    .flatMap((u) => (u.run?.nextRun ? [{ unit: u, run: u.run, at: u.run.nextRun }] : []))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(0, NEXT);
  return (
    <>
      {/* With "failed only" the list is this already. */}
      {!filter.failed && (
        <Panel label="Did not go well" className="max-h-[min(34rem,60dvh)]" empty={failures.length === 0 && `Nothing failed over the last ${filter.window}.`}>
          {failures.map((e) => (
            <PanelRow
              key={e.id}
              href={e.href}
              lead={<StatusDot tone={e.tone} label={e.status} className="mt-1.5" />}
              title={e.title ?? e.summary}
              wrap
              detail={[e.title && e.summary, e.note, e.server?.name].filter(Boolean).join(" · ")}
              side={<RelativeTime at={e.at} />}
            />
          ))}
        </Panel>
      )}
      {next.length > 0 && (
        <Panel label="Runs next">
          {next.map(({ unit, run, at }) => (
            <PanelRow key={unit.key} href={run.href} title={`${nameOf(unit.ref)}${run.kind === "backup" ? ", backup" : ""}`} detail={unit.serverName} side={<RelativeTime future at={at} />} />
          ))}
        </Panel>
      )}
    </>
  );
}
