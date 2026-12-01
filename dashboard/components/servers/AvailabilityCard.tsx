import type { Availability } from "@/contract/types";
import type { Loaded } from "@/lib/data";
import { AVAILABILITY_RANGES, SHOWN_INCIDENTS, availabilityRangeLabel, availabilityView, formatIncident, type AvailabilityRange } from "@/lib/availability-core";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/status";
import { Skeleton } from "@/components/ui/skeleton";
import { Section } from "@/components/servers/ledger";
import { Notice } from "@/components/states";
import { RelativeTime } from "@/components/relative-time";
import { RangeNav } from "@/components/StatsHistory";

const absolute = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

/** How long the service was up over the last day, week or month, and when it was not, as the agent judged it. */
export async function AvailabilityCard({ href, range, availability }: { href: (r: AvailabilityRange) => string; range: AvailabilityRange; availability: Promise<Loaded<Availability>> }) {
  const result = await availability;

  let body;
  if (result.error !== undefined) {
    body = <Notice title="The availability could not be read">{result.error}</Notice>;
  } else {
    const a = result.data;
    const view = availabilityView(a);
    if (view.kind === "none") {
      body = <p className="text-sm text-muted-foreground">No availability yet. The agent records it from the first time it sees this service running: deploy a version, then come back.</p>;
    } else if (view.kind === "just-started") {
      body = (
        <p className="text-sm text-muted-foreground">
          The agent started watching this service <RelativeTime at={view.since} />: there is nothing to average yet.
        </p>
      );
    } else {
      const shown = a.incidents.slice(0, SHOWN_INCIDENTS);
      body = (
        <>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className={cn("text-lg font-medium tabular", view.down && "text-warning-text")}>{view.uptime}</span>
            <span className="text-sm text-muted-foreground">
              up {view.partial ? <>since {absolute.format(new Date(view.since))} UTC, when the agent started watching</> : <>over the last {availabilityRangeLabel(range)}</>}
            </span>
            {view.ongoing && <StatusBadge view={{ tone: "danger", label: "Down now" }} />}
          </div>
          {view.partial && <p className="text-xs text-muted-foreground">The agent has watched this service for less than {availabilityRangeLabel(range)}: the percentage covers only the part it saw.</p>}
          {shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">No incident in this period.</p>
          ) : (
            <div className="space-y-2">
              <h3 className="text-sm font-medium">Last incidents</h3>
              <ul className="divide-y overflow-hidden rounded-lg border text-sm">
                {shown.map((i) => (
                  <li key={i.start} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2">
                    <span>
                      Down <RelativeTime at={i.start} />
                    </span>
                    <span className="tabular text-muted-foreground">
                      {i.end === null ? `still down after ${formatIncident(i.duration_seconds)}` : `back after ${formatIncident(i.duration_seconds)}`}
                    </span>
                  </li>
                ))}
              </ul>
              {a.incidents.length > shown.length && <p className="text-xs text-muted-foreground">And {a.incidents.length - shown.length} earlier in this period.</p>}
            </div>
          )}
        </>
      );
    }
  }

  return (
    <Section title="Availability" action={<RangeNav label="Availability range" href={href} range={range} ranges={AVAILABILITY_RANGES} />}>
      <p className="max-w-prose text-sm text-muted-foreground">A service counts as down after three failed checks in a row, 15 seconds apart. Time spent deploying does not count.</p>
      {body}
    </Section>
  );
}

/** Placeholder with the section's geometry. */
export function AvailabilitySkeleton() {
  return (
    <div aria-hidden className="space-y-2">
      <div className="flex min-h-6 items-center justify-between">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-4 w-24" />
      </div>
      <Skeleton className="h-4 w-96 max-w-full" />
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}
