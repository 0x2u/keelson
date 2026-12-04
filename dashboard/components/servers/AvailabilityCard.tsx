import type { Availability } from "@/contract/types";
import { RangeNav } from "@/components/servers/StatsHistory";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardList, CardRow } from "@/components/ui/card";
import { Callout, Skeleton } from "@/components/ui/feedback";
import { Section } from "@/components/ui/page";
import { RelativeTime } from "@/components/ui/time";
import { AVAILABILITY_RANGES, SHOWN_INCIDENTS, availabilityRangeLabel, availabilityView, formatIncident, type AvailabilityRange } from "@/lib/availability-core";
import type { Loaded } from "@/lib/data";
import { cn } from "@/lib/utils";

const absolute = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

/** How long the service was up over the last day, week or month, and when it was not, as the agent judged it. */
export async function AvailabilityCard({ href, range, availability }: { href: (r: AvailabilityRange) => string; range: AvailabilityRange; availability: Promise<Loaded<Availability>> }) {
  const result = await availability;

  let body;
  if (result.error !== undefined) {
    body = (
      <Callout tone="warning" title="The availability could not be read">
        {result.error}
      </Callout>
    );
  } else {
    const a = result.data;
    const view = availabilityView(a);
    if (view.kind === "none") {
      body = <Callout tone="muted">No availability yet. The agent records it from the first time it sees this service running: deploy a version, then come back.</Callout>;
    } else if (view.kind === "just-started") {
      body = (
        <Callout tone="muted">
          The agent started watching this service <RelativeTime at={view.since} />: there is nothing to average yet.
        </Callout>
      );
    } else {
      const shown = a.incidents.slice(0, SHOWN_INCIDENTS);
      body = (
        <Card>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 pt-4 pb-4">
            <span className={cn("text-2xl font-semibold tabular", view.down ? "text-warning-text" : "text-fg")}>{view.uptime}</span>
            <span className="text-[13px] text-muted">
              up {view.partial ? <>since {absolute.format(new Date(view.since))} UTC, when the agent started watching</> : <>over the last {availabilityRangeLabel(range)}</>}
            </span>
            {view.ongoing && <StatusBadge view={{ tone: "danger", label: "Down now", live: true }} />}
            {view.partial && <p className="basis-full text-xs text-muted">The agent has watched this service for less than {availabilityRangeLabel(range)}: the percentage covers only the part it saw.</p>}
          </div>
          {shown.length === 0 ? (
            <p className="border-t px-5 py-3 text-[13px] text-muted">No incident in this period.</p>
          ) : (
            <>
              <h3 className="border-t px-5 pt-3 pb-1 text-xs font-medium text-faint">Last incidents</h3>
              <CardList className="border-t-0">
                {shown.map((i) => (
                  <CardRow key={i.start} className="flex-wrap justify-between gap-y-1 py-2.5 text-[13px]">
                    <span>
                      Down <RelativeTime at={i.start} />
                    </span>
                    <span className={cn("tabular", i.end === null ? "text-danger-text" : "text-muted")}>{i.end === null ? `still down after ${formatIncident(i.duration_seconds)}` : `back after ${formatIncident(i.duration_seconds)}`}</span>
                  </CardRow>
                ))}
              </CardList>
              {a.incidents.length > shown.length && <p className="border-t px-5 py-2.5 text-xs text-muted">And {a.incidents.length - shown.length} earlier in this period.</p>}
            </>
          )}
        </Card>
      );
    }
  }

  return (
    <Section
      title="Availability"
      description="A service counts as down after three failed checks in a row, 15 seconds apart. Time spent deploying does not count."
      actions={<RangeNav label="Availability range" href={href} range={range} ranges={AVAILABILITY_RANGES} />}
    >
      {body}
    </Section>
  );
}

/** Placeholder with the section's geometry. */
export function AvailabilitySkeleton() {
  return (
    <div aria-hidden className="space-y-3">
      <div className="flex items-end justify-between">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-8 w-36 rounded-lg" />
      </div>
      <Skeleton className="h-32 w-full rounded-xl" />
    </div>
  );
}
