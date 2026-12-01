import Link from "next/link";
import type { Metadata } from "next";
import { ActivityFilters } from "@/components/activity/ActivityFilters";
import { ActivityRow, UnansweredRow } from "@/components/activity/ActivityRow";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PageHeader } from "@/components/page-header";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { PAGE_SIZE, filterHref, parseFilter } from "@/lib/activity-core";
import { loadActivity } from "@/lib/activity";
import { listServers } from "@/lib/servers";

export const metadata: Metadata = { title: "Activity" };

/** An empty list: one sentence and at most one action. */
function EmptyLine({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <p className="max-w-prose text-sm text-muted-foreground">
      {children}
      {action && <span className="ml-2 font-medium text-foreground underline-offset-4 [&_a]:underline">{action}</span>}
    </p>
  );
}

export default async function ActivityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const filter = parseFilter(await searchParams);
  const generatedAt = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const serverCount = listServers().length;
  const feed = await loadActivity(filter);
  const filtered = filter.kind !== undefined || filter.server !== undefined || filter.project !== undefined || filter.service !== undefined || filter.actor !== undefined || filter.failed;
  const rows = feed.events.length + feed.unanswered.length;

  return (
    <>
      <PageHeader title="Activity" actions={<LiveRefresh generatedAt={generatedAt} />} />

      <div className="space-y-6">
        {serverCount > 0 && <ActivityFilters filter={filter} options={feed.options} />}

        {feed.gaps.map((g) => (
          <Notice key={`${g.server.id}:${g.source}`} tone="warning" title={`Part of ${g.server.name}'s history is missing`}>
            The {g.source} of {g.server.name} could not be read ({g.reason}), so what it holds is not listed below.
          </Notice>
        ))}

        {serverCount === 0 ? (
          <EmptyLine action={<Link href="/servers/new">Add a server</Link>}>Deployments are recorded by a server&apos;s agent. Add a server to start seeing them here.</EmptyLine>
        ) : rows === 0 ? (
          <EmptyLine
            action={
              filtered || filter.window !== "7d" ? (
                <Link href={filterHref(filter, { kind: undefined, server: undefined, project: undefined, service: undefined, actor: undefined, failed: false, window: "7d" })}>Clear the filters</Link>
              ) : undefined
            }
          >
            {filtered ? "Nothing matches these filters. Try another kind, project, person or period." : "Nothing happened in this period. Deployments, job runs, alerts and changes made from the dashboard, the API or a CI workflow show up here."}
          </EmptyLine>
        ) : (
          <ul className="divide-y rounded-lg border" data-testid="activity">
            {feed.unanswered.map((s) => (
              <UnansweredRow key={s.id} server={s} />
            ))}
            {feed.events.map((e) => (
              <ActivityRow key={e.id} event={e} />
            ))}
          </ul>
        )}

        {feed.events.length > 0 && (feed.more || feed.capped) && (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-muted-foreground" data-testid="activity-count">
              Showing {feed.events.length} of {feed.total}
              {feed.capped ? `. This is the most the list shows: narrow it down (a shorter period, one server or kind) to reach older events.` : "."}
            </p>
            {feed.more && (
              <Button asChild variant="outline">
                <Link href={filterHref(filter, { limit: filter.limit + PAGE_SIZE })} scroll={false}>
                  Load more
                </Link>
              </Button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
