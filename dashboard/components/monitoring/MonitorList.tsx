import Link from "next/link";
import { Suspense } from "react";
import { AlarmsPanel, ChangesPanel, Panel, PanelNote, PanelRow, SitesPanel, type PanelHead } from "@/components/kit/panels";
import { LiveLogs } from "@/components/service/LiveLogs";
import { ContainerUsage } from "@/components/service/ContainerUsage";
import { StatusDot } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/feedback";
import { RelativeTime } from "@/components/ui/time";
import type { Traffic, TrafficError } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import type { AttentionItem } from "@/lib/attention-core";
import { nameOf, type Operation, type Unit } from "@/lib/console-core";
import { load } from "@/lib/data";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import type { Range } from "@/lib/history-core";
import { EVERYTHING, LISTS, logSources, type ListMetric, type Subject, type Widget } from "@/lib/monitoring-core";
import { serviceHref } from "@/lib/nav-core";
import { serverAgent, serverTraffic, serviceStats } from "@/lib/server-data";
import type { SiteCheck } from "@/lib/site-watch-core";
import { jobRunStatus, type StatusView } from "@/lib/status-core";
import { compactCount, formatMs, trafficGap } from "@/lib/traffic-core";

/** What the lists are made of, as the account sees it: read once for the page. */
export interface Watched {
  snapshots: ServerSnapshot[];
  /** Held to some projects: the snapshots have those and nothing of the machines. */
  limited: boolean;
  units: Unit[];
  items: AttentionItem[];
  operations: Operation[];
  sites: SiteCheck[];
}

/** One list of the monitoring page, of everything, a server or a service. */
export function MonitorList({ widget: w, subject, range, watched }: { widget: Widget & { metric: ListMetric }; subject: Subject; range: Range; watched: Watched }) {
  const here = <T extends { serverId: string }>(all: readonly T[]) => (w.server === EVERYTHING ? all : all.filter((x) => x.serverId === w.server));
  const everywhere = w.server === EVERYTHING;
  const name = LISTS[w.metric].label;
  const head: PanelHead = {
    label: `${name}, ${subject.label}`,
    title: everywhere ? (
      name
    ) : (
      <>
        <Link href={subject.href} className="text-muted hover:text-fg hover:underline">
          {subject.label}
        </Link>
        <span className="text-faint"> · </span>
        {name}
      </>
    ),
    className: "h-full",
  };
  switch (w.metric) {
    case "alarms":
      return <AlarmsPanel {...head} items={watched.items.filter((i) => everywhere || i.server.id === w.server)} />;
    case "services": {
      // What is wrong first, then the order of the console.
      const units = [...here(watched.units)].filter((u) => u.kind !== "job").sort((a, b) => rank(a) - rank(b));
      return (
        <Panel {...head} note={units.length > 0 ? `${units.filter((u) => u.view.tone === "success").length} of ${units.length} live` : undefined} empty={units.length === 0 && "No service yet."}>
          {units.map((u) => (
            <PanelRow
              key={u.key}
              href={u.href}
              lead={<StatusDot tone={u.view.tone} live={u.view.live} label={u.view.label} className="mt-1.5" />}
              title={nameOf(u.ref)}
              detail={u.reason ?? (everywhere ? `${u.serverName} · ${u.view.label}` : u.view.label)}
              side={
                u.logs && u.reachable ? (
                  <Suspense fallback={<Skeleton className="h-3 w-24" />}>
                    <ContainerUsage history={serviceStats(u.serverId, refKey(u.ref))} />
                  </Suspense>
                ) : undefined
              }
            />
          ))}
        </Panel>
      );
    }
    case "sites":
      return <SitesPanel {...head} sites={here(watched.sites)} />;
    case "logs": {
      if (w.service !== undefined) {
        const unit = watched.units.find((u) => u.serverId === w.server && refKey(u.ref) === w.service);
        return (
          <Panel {...head} bare empty={!unit?.logs && (unit?.reachable === false ? "The server does not answer." : "It does not run now.")}>
            <LiveLogs compact url={`/api/servers/${encodeURIComponent(w.server)}/services/${encodeURIComponent(w.service)}/logs?tail=200`} name={w.service} visits={(unit?.hosts.length ?? 0) > 0} />
          </Panel>
        );
      }
      const { sources, of } = logSources(watched.snapshots, everywhere ? undefined : w.server);
      return (
        <Panel {...head} bare note={sources.length < of ? `the first ${sources.length} of ${of} services` : `${of} ${of === 1 ? "service" : "services"}`} empty={of === 0 && "No service runs now."}>
          <LiveLogs compact merged visits={sources.some((s) => s.visits)} url={everywhere ? "/api/logs" : `/api/logs?server=${encodeURIComponent(w.server)}`} name={everywhere ? "all services" : subject.label} />
        </Panel>
      );
    }
    case "deployments":
      return <ChangesPanel {...head} server={everywhere} changes={here(watched.operations).filter((o) => o.kind === "deployment")} />;
    case "jobs": {
      const units = here(watched.units).filter((u) => u.run !== undefined);
      return (
        <Panel {...head} empty={units.length === 0 && "No job and no backup."}>
          {units.map((u) => {
            const run = u.run!;
            const view: StatusView = run.lastRun ? jobRunStatus(run.lastRun.status) : { tone: "muted", label: "Never ran" };
            return (
              <PanelRow
                key={u.key}
                href={run.href}
                lead={<StatusDot tone={view.tone} live={view.live} label={view.label} className="mt-1.5" />}
                title={`${nameOf(u.ref)}${run.kind === "backup" ? ", backup" : ""}`}
                detail={run.lastRun?.status === "failed" && run.lastRun.detail ? run.lastRun.detail : <>{view.label}{run.lastRun && <> <RelativeTime at={run.lastRun.startedAt} /></>}</>}
                side={run.nextRun ? <>next <RelativeTime future at={run.nextRun} /></> : undefined}
              />
            );
          })}
        </Panel>
      );
    }
    case "failures":
      return (
        <Panel {...head} note={`last ${range}`}>
          <Suspense key={range} fallback={<li className="p-4"><Skeleton className="h-24 w-full" /></li>}>
            <Failures widget={w} range={range} watched={watched} />
          </Suspense>
        </Panel>
      );
  }
}

const RANK: Partial<Record<StatusView["tone"], number>> = { danger: 0, warning: 1, info: 2 };
const rank = (u: Unit): number => (u.alarm === "critical" ? 0 : u.alarm ? 1 : (RANK[u.view.tone] ?? 3));

/** The latest requests answered with a server error, of every host; when there is none, what each host served. */
async function Failures({ widget: w, range, watched }: { widget: Widget; range: Range; watched: Watched }) {
  const servers = watched.snapshots.filter((s) => s.reach === "up" && (w.server === EVERYTHING || s.server.id === w.server));
  const answers = await Promise.all(
    servers.flatMap(({ server: { id }, projects, proxy }) => {
      if (w.service !== undefined) return [serverTraffic(id, range, w.service)];
      // An account held to some projects is told of the requests of those alone.
      if (watched.limited) return projects.map((p) => load(serverAgent(id).get("GET /v2/traffic", { query: { range, project: p.name } })));
      return proxy ? [serverTraffic(id, range)] : [];
    }),
  );
  const read = answers.flatMap((a): Traffic[] => (a.data ? [a.data] : []));
  const errors = read.flatMap((t): TrafficError[] => t.errors).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  if (errors.length === 0) {
    const gap = read.length > 0 && read.every((t) => trafficGap(t)) ? trafficGap(read[0]) : undefined;
    const hosts = read
      .flatMap((t) => t.hosts)
      .filter((h) => h.host !== "" && h.totals.requests > 0)
      .sort((a, b) => b.totals.requests - a.totals.requests);
    return (
      <>
        <PanelNote>{read.length === 0 ? (answers.find((a) => a.error)?.error ?? "No server answers.") : gap ? `${gap.title}.` : `No request failed over the last ${range}.${hosts.length > 0 ? " What was served:" : ""}`}</PanelNote>
        {hosts.map(({ host, service, totals }) => (
          <PanelRow
            key={host}
            href={service && serviceHref(service)}
            title={host}
            detail={`95% within ${formatMs(totals.p95_ms, totals.requests)}${totals.status_4xx > 0 ? ` · ${compactCount(totals.status_4xx)} refused or not found` : ""}`}
            side={`${compactCount(totals.requests)} ${totals.requests === 1 ? "request" : "requests"}`}
          />
        ))}
      </>
    );
  }
  return errors.map((e, i) => (
    <PanelRow
      key={`${e.time}-${i}`}
      href={e.service ? serviceHref(e.service) : undefined}
      lead={<span className="text-xs leading-5 font-medium text-danger-text tabular">{e.status}</span>}
      title={
        <span className="font-mono text-[12px]" title={`${e.method} ${e.host}${e.path}`}>
          {e.method} {e.path}
        </span>
      }
      detail={`${e.host} · ${formatMs(e.duration_ms)}`}
      side={<RelativeTime at={e.time} />}
    />
  ));
}
