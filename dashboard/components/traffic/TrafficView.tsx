import Link from "next/link";
import type { Traffic, TrafficRange } from "@/contract/types";
import { ChartsSkeleton } from "@/components/servers/ServerSkeleton";
import { Chart, RangeNav, type ChartAbout } from "@/components/servers/StatsHistory";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Stat, STAT_GROUP } from "@/components/ui/data";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section, TextLink } from "@/components/ui/page";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { Loaded } from "@/lib/data";
import { formatBytes } from "@/lib/format";
import { niceMax } from "@/lib/history-core";
import type { TrafficMetric } from "@/lib/monitoring-core";
import { serviceHref } from "@/lib/nav-core";
import { TRAFFIC_RANGES, compactCount, errorTone, formatMs, formatPercent, perMinute, trafficGap, trafficRangeSeconds } from "@/lib/traffic-core";
import { cn } from "@/lib/utils";

/** The last day in three figures, for a page that is about something else; nothing when the traffic is not known. `href` has the rest. */
export async function TrafficGlance({ traffic, href }: { traffic: Promise<Loaded<Traffic>>; href: string }) {
  const { data: t } = await traffic;
  if (!t || trafficGap(t)) return null;
  const tone = errorTone(t.totals, t.alert_percent);
  return (
    <Section title="Last 24 hours" actions={<TextLink href={href} className="text-[13px]">Metrics</TextLink>}>
      <div className={cn(STAT_GROUP, "grid-cols-3 lg:grid-cols-3")}>
        <Stat label="Requests" value={compactCount(t.totals.requests)} />
        <Stat label="Server errors" tone={tone === "danger" || tone === "warning" ? tone : undefined} value={formatPercent(t.totals.error_percent)} />
        <Stat label="Response time, p95" value={formatMs(t.totals.p95_ms, t.totals.requests)} />
      </div>
    </Section>
  );
}

/** One measure of what the proxy served; `traffic` has points (see trafficGap). `to` is now, in milliseconds. */
export function TrafficChart({ metric, traffic: t, range, to, about }: { metric: TrafficMetric; traffic: Traffic; range: TrafficRange; to: number; about?: ChartAbout }) {
  const step = t.step_seconds;
  const shared = { points: t.points, about, from: to - trafficRangeSeconds(range) * 1000, to, gap: step * 3 * 1000, range };
  if (metric === "requests") {
    const rpm = (p: { requests: number }) => perMinute(p.requests, step);
    return <Chart title="Requests per minute" pick={(p) => ({ avg: rpm(p), peak: rpm(p) })} max={niceMax(Math.max(...t.points.map(rpm)), 1)} format={compactCount} {...shared} />;
  }
  if (metric === "errors") return <Chart title="Errors (5xx)" pick={(p) => ({ avg: p.error_percent, peak: p.error_percent })} max={niceMax(Math.max(t.alert_percent, ...t.points.map((p) => p.error_percent)), 1)} format={formatPercent} {...shared} />;
  return <Chart title="Latency (median, p95 pale)" pick={(p) => ({ avg: p.p50_ms, peak: p.p95_ms })} max={niceMax(Math.max(...t.points.map((p) => p.p95_ms)), 10)} format={(v) => formatMs(v)} {...shared} />;
}

/**
 * What the proxy served over a range, from the access log the agent reads: the totals, requests per minute, the share of 5xx
 * and the latency over time, the hosts (on a server's page), and the latest requests answered with a 5xx. `hosts` lists the
 * hosts one by one; a service's page has few and leaves them out.
 */
export async function TrafficView({ traffic, range, href, hosts, description }: { traffic: Promise<Loaded<Traffic>>; range: TrafficRange; href: (r: TrafficRange) => string; hosts: boolean; description: string }) {
  const result = await traffic;
  const nav = <RangeNav label="Traffic range" href={href} range={range} ranges={TRAFFIC_RANGES} />;
  if (result.error !== undefined) {
    return (
      <Section title="Traffic" description={description} actions={nav}>
        <Callout tone="warning" title="The traffic could not be read">
          {result.error}
        </Callout>
      </Section>
    );
  }
  const t = result.data;
  const gap = trafficGap(t);
  if (gap) {
    return (
      <Section title="Traffic" description={description} actions={nav}>
        <Card>
          <EmptyState icon={<ICONS.activity />} title={gap.title} description={gap.text} />
        </Card>
      </Section>
    );
  }

  const to = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const tone = errorTone(t.totals, t.alert_percent);

  return (
    <Section title="Traffic" description={description} actions={nav}>
      <div className="space-y-4">
      <div className={STAT_GROUP}>
        <Stat label="Requests" value={<span className="tabular">{compactCount(t.totals.requests)}</span>} hint={`${compactCount(perMinute(t.totals.requests, trafficRangeSeconds(range)))} a minute on average`} />
        <Stat
          label="Errors (5xx)"
          tone={tone === "danger" ? "danger" : tone === "warning" ? "warning" : undefined}
          value={<span className="tabular">{formatPercent(t.totals.error_percent)}</span>}
          hint={`${compactCount(t.totals.status_5xx)} answers · alert from ${t.alert_percent}%`}
        />
        <Stat label="Latency p95" value={<span className="tabular">{formatMs(t.totals.p95_ms, t.totals.requests)}</span>} hint={`median ${formatMs(t.totals.p50_ms, t.totals.requests)} · p99 ${formatMs(t.totals.p99_ms, t.totals.requests)}`} />
        <Stat label="Sent" value={<span className="tabular">{formatBytes(t.totals.bytes)}</span>} hint={`${compactCount(t.totals.status_4xx)} answers 4xx, ${compactCount(t.totals.status_3xx)} 3xx`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <TrafficChart metric="requests" traffic={t} range={range} to={to} />
        <TrafficChart metric="errors" traffic={t} range={range} to={to} />
        <TrafficChart metric="latency" traffic={t} range={range} to={to} />
      </div>

      {hosts && t.hosts.length > 0 && (
        <Card>
          <Table>
            <THead>
              <TR>
                <TH>Host</TH>
                <TH>Service</TH>
                <TH className="text-right">Requests</TH>
                <TH className="text-right">Errors</TH>
                <TH className="text-right">p95</TH>
                <TH className="text-right">Sent</TH>
              </TR>
            </THead>
            <TBody>
              {t.hosts.map((h) => {
                const ht = errorTone(h.totals, t.alert_percent);
                return (
                  <TR key={h.host || "(none)"}>
                    <TD className="font-mono text-[13px]">{h.host || <span className="text-muted">No route (scanners, old names)</span>}</TD>
                    <TD>{h.service ? <Link href={serviceHref(h.service)}>{h.service.service}</Link> : <span className="text-muted">–</span>}</TD>
                    <TD className="text-right tabular">{compactCount(h.totals.requests)}</TD>
                    <TD className="text-right tabular">{h.totals.requests === 0 ? "–" : <Badge tone={ht === "success" ? "muted" : ht}>{formatPercent(h.totals.error_percent)}</Badge>}</TD>
                    <TD className="text-right tabular">{formatMs(h.totals.p95_ms, h.totals.requests)}</TD>
                    <TD className="text-right tabular">{formatBytes(h.totals.bytes)}</TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </Card>
      )}

      <Card>
        {t.errors.length === 0 ? (
          <EmptyState icon={<ICONS.activity />} title="No 5xx answer" description={`No request was answered with a server error over the last ${range}.`} />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Latest 5xx</TH>
                <TH>Request</TH>
                <TH className="text-right">Status</TH>
                <TH className="text-right">Took</TH>
              </TR>
            </THead>
            <TBody>
              {t.errors.map((e, i) => (
                <TR key={`${e.time}-${i}`}>
                  <TD className="whitespace-nowrap text-muted">
                    <RelativeTime at={e.time} />
                  </TD>
                  <TD className="max-w-[36rem] truncate font-mono text-[13px]" title={`${e.method} ${e.host}${e.path}`}>
                    {e.method} {hosts && <span className="text-muted">{e.host}</span>}
                    {e.path}
                  </TD>
                  <TD className="text-right tabular">
                    <Badge tone="danger">{e.status}</Badge>
                  </TD>
                  <TD className="text-right tabular">{formatMs(e.duration_ms)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {t.source.last_line && (
        <p className="text-xs text-muted">
          From {t.source.access_log}, last request read <RelativeTime at={t.source.last_line} />.
        </p>
      )}
      </div>
    </Section>
  );
}

/** Placeholder with the section's geometry. */
export function TrafficSkeleton() {
  return <ChartsSkeleton charts={3} />;
}
