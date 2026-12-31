import type { Metadata } from "next";
import Link from "next/link";
import { ActivityFilters } from "@/components/activity/ActivityFilters";
import { ActivityAside } from "@/components/activity/ActivityAside";
import { ActivityRow, UnansweredRow } from "@/components/activity/ActivityRow";
import { LiveRefresh } from "@/components/kit/live";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, PageHeader, WithAside } from "@/components/ui/page";
import { ANY_PROJECT } from "@/lib/accounts-core";
import { loadActivity } from "@/lib/activity";
import { PAGE_SIZE, filterHref, parseFilter, type ActivityEvent } from "@/lib/activity-core";
import { listServers } from "@/lib/servers";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Activity" };
export const dynamic = "force-dynamic";

const DAY = new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });

/** The events of one UTC day, newest day first (the feed is already newest first). */
function byDay(events: ActivityEvent[]): { day: string; label: string; events: ActivityEvent[] }[] {
  const days: { day: string; label: string; events: ActivityEvent[] }[] = [];
  for (const e of events) {
    const day = e.at.slice(0, 10);
    const last = days.at(-1);
    if (last?.day === day) last.events.push(e);
    else days.push({ day, label: DAY.format(new Date(`${day}T12:00:00Z`)), events: [e] });
  }
  return days;
}

export default async function ActivityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read", project: ANY_PROJECT });
  const filter = parseFilter(await searchParams);
  const serverCount = listServers().length;
  const feed = await loadActivity(filter);
  const filtered = filter.kind !== undefined || filter.server !== undefined || filter.project !== undefined || filter.service !== undefined || filter.actor !== undefined || filter.failed;
  const empty = feed.events.length + feed.unanswered.length === 0;
  const days = byDay(feed.events);

  return (
    <>
      <LiveRefresh />
      <PageHeader
        title="Activity"
        description="Everything that happened, newest first: deployments, job runs, backups, alerts, changes made through the dashboard, the API or CI, and security events."
      />
      <WithAside aside={serverCount > 0 && <ActivityAside filter={filter} failures={feed.failures} />}>
        <PageBody>
          {serverCount > 0 && <ActivityFilters filter={filter} options={feed.options} />}

          {feed.gaps.map((g) => (
            <Callout key={`${g.server.id}:${g.source}`} tone="warning" title={`Part of ${g.server.name}'s history is missing`}>
              The {g.source} of {g.server.name} could not be read ({g.reason}), so what it holds is not listed below.
            </Callout>
          ))}

          {serverCount === 0 ? (
            <EmptyState
              size="page"
              icon={<ICONS.activity />}
              title="Nothing recorded yet"
              description="Deployments are recorded by a server's agent. Add a server to start seeing them here."
              actions={
                <Button variant="primary" asChild>
                  <Link href="/servers/new">Add a server</Link>
                </Button>
              }
            />
          ) : empty ? (
            <Card>
              <EmptyState
                icon={<ICONS.activity />}
                title={filtered ? "Nothing matches these filters" : "Nothing happened in this period"}
                description={filtered ? "Try another kind, project, person or period." : "Deployments, job runs, alerts and changes made from the dashboard, the API or a CI workflow show up here."}
                actions={
                  filtered || filter.window !== "7d" ? (
                    <Button asChild>
                      <Link href={filterHref(filter, { kind: undefined, server: undefined, project: undefined, service: undefined, actor: undefined, failed: false, window: "7d" })}>Clear the filters</Link>
                    </Button>
                  ) : undefined
                }
              />
            </Card>
          ) : (
            <div className="space-y-6" data-testid="activity">
              {feed.unanswered.length > 0 && (
                <Card className="overflow-hidden">
                  <ul className="divide-y">
                    {feed.unanswered.map((s) => (
                      <UnansweredRow key={s.id} server={s} />
                    ))}
                  </ul>
                </Card>
              )}
              {days.map((d) => (
                <section key={d.day} aria-label={d.label}>
                  <h2 className="mb-2 flex items-baseline gap-2 px-1 text-[13px] font-semibold text-fg">
                    {d.label}
                    <span className="text-xs font-normal text-faint tabular">{d.events.length}</span>
                  </h2>
                  <Card className="overflow-hidden">
                    <ul className="divide-y">
                      {d.events.map((e) => (
                        <ActivityRow key={e.id} event={e} />
                      ))}
                    </ul>
                  </Card>
                </section>
              ))}
            </div>
          )}

          {feed.events.length > 0 && (feed.more || feed.capped) && (
            <div className="flex flex-col items-center gap-3 pt-2 text-center">
              <p className="text-[13px] text-muted" data-testid="activity-count">
                Showing {feed.events.length} of {feed.total}
                {feed.capped ? ". This is the most the list shows: narrow it down (a shorter period, one server or kind) to reach older events." : "."}
              </p>
              {feed.more && (
                <Button asChild>
                  <Link href={filterHref(filter, { limit: filter.limit + PAGE_SIZE })} scroll={false}>
                    Load more
                  </Link>
                </Button>
              )}
            </div>
          )}
        </PageBody>
      </WithAside>
    </>
  );
}
