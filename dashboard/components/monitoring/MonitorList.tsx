import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { LiveLogs } from "@/components/service/LiveLogs";
import { ContainerUsage } from "@/components/service/ContainerUsage";
import { splitMessage } from "@/components/home/NeedsAttention";
import { siteVerdict } from "@/components/projects/SiteState";
import { StatusDot } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/feedback";
import { RowLink } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { Traffic, TrafficError } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import type { AttentionItem } from "@/lib/attention-core";
import { nameOf, type Operation, type Unit } from "@/lib/console-core";
import { load } from "@/lib/data";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import type { Range } from "@/lib/history-core";
import { versionText } from "@/lib/image-ref-core";
import { EVERYTHING, LISTS, logSources, type ListMetric, type Subject, type Widget } from "@/lib/monitoring-core";
import { serviceHref } from "@/lib/nav-core";
import { serverAgent, serverTraffic, serviceStats } from "@/lib/server-data";
import type { SiteCheck } from "@/lib/site-watch-core";
import { jobRunStatus, type StatusView } from "@/lib/status-core";
import { formatMs, trafficGap } from "@/lib/traffic-core";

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
  switch (w.metric) {
    case "alarms": {
      const items = watched.items.filter((i) => everywhere || i.server.id === w.server);
      return (
        <Frame metric={w.metric} subject={subject} note={items.length > 0 ? items.length : undefined} empty={items.length === 0 && "Nothing needs a look."}>
          {items.map((i) => {
            const { what, why } = splitMessage(i.message);
            return (
              <Row
                key={i.id}
                href={i.actions[0].href}
                lead={<StatusDot tone={i.severity === "critical" ? "danger" : i.severity === "warning" ? "warning" : "info"} label={i.severity} className="mt-1.5" />}
                title={what}
                wrap
                detail={why ? <span title={why}>{`${i.server.name} · ${why}`}</span> : i.server.name}
                side={i.since && <RelativeTime at={i.since} />}
              />
            );
          })}
        </Frame>
      );
    }
    case "services": {
      // What is wrong first, then the order of the console.
      const units = [...here(watched.units)].filter((u) => u.kind !== "job").sort((a, b) => rank(a) - rank(b));
      return (
        <Frame metric={w.metric} subject={subject} note={units.length > 0 ? `${units.filter((u) => u.view.tone === "success").length} of ${units.length} live` : undefined} empty={units.length === 0 && "No service yet."}>
          {units.map((u) => (
            <Row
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
        </Frame>
      );
    }
    case "sites": {
      const sites = [...here(watched.sites)].sort((a, b) => Number(b.down) - Number(a.down) || Number(a.outcome === "up") - Number(b.outcome === "up") || a.host.localeCompare(b.host));
      return (
        <Frame metric={w.metric} subject={subject} note={sites.length > 0 ? `${sites.filter((s) => s.outcome === "up").length} of ${sites.length} up` : undefined} empty={sites.length === 0 && "Nothing visited yet: a site that is live is visited every minute."}>
          {sites.map((s) => {
            const { tone, label } = siteVerdict(s);
            return (
              <Row
                key={`${s.serverId}|${s.host}`}
                external
                href={`https://${s.host}`}
                lead={<StatusDot tone={tone} label={label} className="mt-1.5" />}
                title={s.host}
                detail={
                  <>
                    {s.outcome === "up" ? "Up" : label}
                    {s.failingSince !== null && <> since <RelativeTime at={s.failingSince} /></>} · seen <RelativeTime at={s.checkedAt} />
                  </>
                }
                side={s.outcome === "up" && s.durationMs !== null ? formatMs(s.durationMs) : undefined}
              />
            );
          })}
        </Frame>
      );
    }
    case "logs": {
      if (w.service !== undefined) {
        const unit = watched.units.find((u) => u.serverId === w.server && refKey(u.ref) === w.service);
        return (
          <Frame metric={w.metric} subject={subject} bare empty={!unit?.logs && (unit?.reachable === false ? "The server does not answer." : "It does not run now.")}>
            <LiveLogs compact url={`/api/servers/${encodeURIComponent(w.server)}/services/${encodeURIComponent(w.service)}/logs?tail=200`} name={w.service} visits={(unit?.hosts.length ?? 0) > 0} />
          </Frame>
        );
      }
      const { sources, of } = logSources(watched.snapshots, everywhere ? undefined : w.server);
      return (
        <Frame metric={w.metric} subject={subject} bare note={sources.length < of ? `the first ${sources.length} of ${of} services` : `${of} ${of === 1 ? "service" : "services"}`} empty={of === 0 && "No service runs now."}>
          <LiveLogs compact merged visits={sources.some((s) => s.visits)} url={everywhere ? "/api/logs" : `/api/logs?server=${encodeURIComponent(w.server)}`} name={everywhere ? "all services" : subject.label} />
        </Frame>
      );
    }
    case "deployments": {
      const operations = here(watched.operations).filter((o) => o.kind === "deployment");
      return (
        <Frame metric={w.metric} subject={subject} empty={operations.length === 0 && "Nothing was deployed yet."}>
          {operations.map((o) => (
            <Row
              key={`${o.serverId}|${o.id}`}
              href={o.href}
              lead={<StatusDot tone={o.view.tone} live={o.view.live} label={o.view.label} className="mt-1.5" />}
              title={o.title ?? `${nameOf(o.ref)}${o.version ? ` ${versionText(o.version)}` : ""}`}
              detail={o.error ?? [o.title && nameOf(o.ref), o.view.label, everywhere && o.serverName, o.by && `by ${o.by}`].filter(Boolean).join(" · ")}
              side={<RelativeTime at={o.finishedAt ?? o.startedAt} />}
            />
          ))}
        </Frame>
      );
    }
    case "jobs": {
      const units = here(watched.units).filter((u) => u.run !== undefined);
      return (
        <Frame metric={w.metric} subject={subject} empty={units.length === 0 && "No job and no backup."}>
          {units.map((u) => {
            const run = u.run!;
            const view: StatusView = run.lastRun ? jobRunStatus(run.lastRun.status) : { tone: "muted", label: "Never ran" };
            return (
              <Row
                key={u.key}
                href={run.href}
                lead={<StatusDot tone={view.tone} live={view.live} label={view.label} className="mt-1.5" />}
                title={`${nameOf(u.ref)}${run.kind === "backup" ? ", backup" : ""}`}
                detail={run.lastRun?.status === "failed" && run.lastRun.detail ? run.lastRun.detail : <>{view.label}{run.lastRun && <> <RelativeTime at={run.lastRun.startedAt} /></>}</>}
                side={run.nextRun ? <>next <RelativeTime future at={run.nextRun} /></> : undefined}
              />
            );
          })}
        </Frame>
      );
    }
    case "failures":
      return (
        <Frame metric={w.metric} subject={subject} note={`last ${range}`}>
          <Suspense key={range} fallback={<li className="p-4"><Skeleton className="h-24 w-full" /></li>}>
            <Failures widget={w} range={range} watched={watched} />
          </Suspense>
        </Frame>
      );
  }
}

const RANK: Partial<Record<StatusView["tone"], number>> = { danger: 0, warning: 1, info: 2 };
const rank = (u: Unit): number => (u.alarm === "critical" ? 0 : u.alarm ? 1 : (RANK[u.view.tone] ?? 3));

/** The latest requests answered with a server error, of every host. */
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
    return <Nothing>{read.length === 0 ? (answers.find((a) => a.error)?.error ?? "No server answers.") : gap ? `${gap.title}.` : `No request failed over the last ${range}.`}</Nothing>;
  }
  return errors.map((e, i) => (
    <Row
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

/** A panel: what it is, a word of its state, and what it lists, scrolled inside. `bare` leaves the inside to its content. */
function Frame({ metric, subject, note, empty, bare = false, children }: { metric: ListMetric; subject: Subject; note?: ReactNode; empty?: ReactNode; bare?: boolean; children: ReactNode }) {
  return (
    <section aria-label={`${LISTS[metric].label}, ${subject.label}`} className="flex h-full min-w-0 flex-col overflow-hidden rounded-xl bg-surface shadow-card">
      <header className="flex items-baseline justify-between gap-3 border-b px-4 py-2.5">
        <h2 className="min-w-0 truncate text-[13px] font-medium text-fg">
          {subject.server !== EVERYTHING && (
            <>
              <Link href={subject.href} className="text-muted hover:text-fg hover:underline">
                {subject.label}
              </Link>
              <span className="text-faint"> · </span>
            </>
          )}
          {LISTS[metric].label}
        </h2>
        {note !== undefined && <span className="shrink-0 text-xs text-muted tabular">{note}</span>}
      </header>
      {empty ? <p className="p-4 text-[13px] text-muted">{empty}</p> : bare ? <div className="flex min-h-0 flex-1 flex-col">{children}</div> : <ul className="min-h-0 flex-1 divide-y overflow-y-auto">{children}</ul>}
    </section>
  );
}

const Nothing = ({ children }: { children: ReactNode }) => <li className="p-4 text-[13px] text-muted">{children}</li>;

/** One line of a list: its state, what it is, what is to know of it, a figure at the right. */
function Row({ href, external = false, lead, title, detail, side, wrap = false }: { href?: string; external?: boolean; lead: ReactNode; title: ReactNode; detail?: ReactNode; side?: ReactNode; /** The title is a sentence: read whole. */ wrap?: boolean }) {
  return (
    <li className="relative flex items-start gap-3 px-4 py-2 transition-colors hover:bg-sunken">
      {lead}
      <div className="min-w-0 flex-1">
        <p className={wrap ? "text-[13px] leading-5 [overflow-wrap:anywhere]" : "truncate text-[13px] leading-5"}>
          {href === undefined ? title : external ? (
            <a href={href} target="_blank" rel="noreferrer" className="font-medium outline-none after:absolute after:inset-0">
              {title}
            </a>
          ) : (
            <RowLink href={href}>{title}</RowLink>
          )}
        </p>
        {detail && <p className="truncate text-xs text-muted">{detail}</p>}
      </div>
      {side && <span className="shrink-0 text-xs leading-5 text-muted tabular">{side}</span>}
    </li>
  );
}
