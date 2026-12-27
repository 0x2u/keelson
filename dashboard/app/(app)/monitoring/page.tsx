import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { MonitorChart } from "@/components/monitoring/MonitorChart";
import { MonitoringBoard } from "@/components/monitoring/MonitoringBoard";
import { NoChart, RangeNav } from "@/components/servers/StatsHistory";
import { Skeleton } from "@/components/ui/feedback";
import { ANY_PROJECT, type Need } from "@/lib/accounts-core";
import { parseRange } from "@/lib/history-core";
import { savedBoard } from "@/lib/monitoring";
import { METRICS, defaultBoard, subjectOf, subjects, widgetKey } from "@/lib/monitoring-core";
import { requireSession } from "@/lib/session";
import { visibleSnapshots } from "@/lib/visible";

export const metadata: Metadata = { title: "Monitoring" };
export const dynamic = "force-dynamic";

/** Each account has its own page, of what it may see. */
const OWN: Need = { role: "read", project: ANY_PROJECT };

export default async function MonitoringPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const account = await requireSession(OWN);
  const range = parseRange((await searchParams).range);
  const snapshots = await visibleSnapshots();
  const all = subjects(snapshots, account.projects !== null);
  const saved = savedBoard(account.id);
  const board = saved ?? defaultBoard(all);
  const silent = new Set(snapshots.filter((s) => s.reach !== "up").map((s) => s.server.id));

  const charts: Record<string, ReactNode> = {};
  for (const w of board) {
    const subject = subjectOf(w, all);
    const title = METRICS[w.metric].label;
    charts[widgetKey(w)] = silent.has(w.server) ? (
      <NoChart title={title} about={subject}>
        The server does not answer.
      </NoChart>
    ) : !subject?.metrics.includes(w.metric) ? (
      <NoChart title={title} about={subject}>
        {subject ? "Not measured any more." : `${w.service ?? "This server"} is not here any more.`}
      </NoChart>
    ) : (
      // The range is part of the key: another one shows that it loads, a refresh keeps what is drawn.
      <Suspense key={range} fallback={<Skeleton className="h-52 w-full rounded-xl" />}>
        <MonitorChart widget={w} subject={subject} range={range} />
      </Suspense>
    );
  }

  return <MonitoringBoard board={board} custom={saved !== null} subjects={all} charts={charts} ranges={<RangeNav label="Range" href={(r) => `/monitoring?range=${r}`} range={range} />} />;
}
