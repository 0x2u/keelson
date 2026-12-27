import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { MonitorChart } from "@/components/monitoring/MonitorChart";
import { MonitorList, type Watched } from "@/components/monitoring/MonitorList";
import { MonitoringBoard } from "@/components/monitoring/MonitoringBoard";
import { LiveRefresh } from "@/components/kit/live";
import { NoChart, RangeNav } from "@/components/servers/StatsHistory";
import { Skeleton } from "@/components/ui/feedback";
import { ANY_PROJECT, type Need } from "@/lib/accounts-core";
import { attention } from "@/lib/attention";
import { consoleData } from "@/lib/console";
import { consoleUnits } from "@/lib/console-core";
import { parseRange } from "@/lib/history-core";
import { savedBoard } from "@/lib/monitoring";
import { METRICS, defaultBoard, isList, seenSites, subjectOf, subjects, widgetKey, type Widget } from "@/lib/monitoring-core";
import { requireSession } from "@/lib/session";
import { siteChecks } from "@/lib/site-watch";
import { visibleSnapshots } from "@/lib/visible";

export const metadata: Metadata = { title: "Monitoring" };
export const dynamic = "force-dynamic";

/** Each account has its own page, of what it may see. */
const OWN: Need = { role: "read", project: ANY_PROJECT };

export default async function MonitoringPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const account = await requireSession(OWN);
  const range = parseRange((await searchParams).range);
  const snapshots = await visibleSnapshots();
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const limited = account.projects !== null;
  const all = subjects(snapshots, limited);
  const saved = savedBoard(account.id);
  const board = saved ?? defaultBoard(all);
  const silent = new Set(snapshots.filter((s) => s.reach !== "up").map((s) => s.server.id));

  const { items } = attention(snapshots, now);
  const { operations, commits } = await consoleData(snapshots, now);
  const watched: Watched = {
    snapshots,
    limited,
    units: consoleUnits(snapshots, items, false, commits),
    items,
    operations,
    sites: seenSites(siteChecks(), snapshots, limited),
  };

  const panels: Record<string, ReactNode> = {};
  for (const w of board) {
    const subject = subjectOf(w, all);
    panels[widgetKey(w)] = panelOf(w);

    function panelOf({ metric, ...rest }: Widget): ReactNode {
      const title = METRICS[metric].label;
      // The lists say what they last knew of a server that is away; a chart has nothing to draw.
      if (!isList(metric) && silent.has(w.server))
        return (
          <NoChart title={title} about={subject}>
            The server does not answer.
          </NoChart>
        );
      if (!subject?.metrics.includes(metric))
        return (
          <NoChart title={title} about={subject}>
            {subject ? "There is nothing of this here any more." : `${w.service ?? "This server"} is not here any more.`}
          </NoChart>
        );
      if (isList(metric)) return <MonitorList widget={{ metric, ...rest }} subject={subject} range={range} watched={watched} />;
      return (
        // The range is part of the key: another one shows that it loads, a refresh keeps what is drawn.
        <Suspense key={range} fallback={<Skeleton className="h-full min-h-48 w-full rounded-xl" />}>
          <MonitorChart widget={{ metric, ...rest }} subject={subject} range={range} />
        </Suspense>
      );
    }
  }

  return (
    <>
      <LiveRefresh slices={["status", "projects", "services", "deployments"]} />
      <MonitoringBoard board={board} custom={saved !== null} subjects={all} panels={panels} ranges={<RangeNav label="Range" href={(r) => `/monitoring?range=${r}`} range={range} />} />
    </>
  );
}
