import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { DeliveryMeasures, OutcomeBar } from "@/components/delivery/DeliveryMeasures";
import { DeliveryScope } from "@/components/delivery/DeliveryScope";
import { FleetPulse, FleetPulseView } from "@/components/home/FleetPulse";
import { overviewStats } from "@/components/home/overview-core";
import { ChangesPanel } from "@/components/kit/panels";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Callout, EmptyState, Skeleton } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, PageHeader, Section, WithAside } from "@/components/ui/page";
import { RowLink, TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { PillLinks } from "@/components/ui/tabs";
import { loadDelivery, loadMisses } from "@/lib/delivery";
import { RANGES, deliveryHref, duration, frequency, isRange, parseScope, percent, type Range, type Scope } from "@/lib/delivery-core";
import type { ServerTraffic } from "@/lib/home-overview-core";
import { canRunServices } from "@/lib/machine-core";
import { serverHref } from "@/lib/nav-core";
import { serverTraffic } from "@/lib/server-data";
import { listServers } from "@/lib/servers";
import { requireSession } from "@/lib/session";
import { visibleSnapshots } from "@/lib/visible";

export const metadata: Metadata = { title: "Delivery" };
export const dynamic = "force-dynamic";

const RANGE_LABEL: Record<Range, string> = { "1d": "24 hours", "7d": "7 days", "30d": "30 days" };

/** The day of the whole fleet: what visitors asked, what failed them, what was shipped, what serves. */
async function Today() {
  const snapshots = await visibleSnapshots();
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const stats = overviewStats(snapshots, now);
  // One read of the proxy per server; it streams in behind the page, so a slow one never holds it.
  const traffic: Promise<ServerTraffic[]> = Promise.all(
    snapshots
      .filter((s) => s.reach === "up" && canRunServices(s.server))
      .map(async (s) => ({ server: { id: s.server.id, name: s.server.name }, traffic: (await serverTraffic(s.server.id, "24h")).data })),
  );
  return (
    <Section id="day" title="The fleet over the last 24 hours">
      <Suspense fallback={<FleetPulseView stats={stats} fleet={undefined} />}>
        <FleetPulse stats={stats} traffic={traffic} now={now} />
      </Suspense>
    </Section>
  );
}

/** What the failure rate is made of: the deployments that did not leave their version serving, and why. */
async function Misses({ range, scope }: { range: Range; scope: Scope }) {
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const misses = await loadMisses(range, scope, now);
  return <ChangesPanel label="Deployments that did not go through" className="max-h-[calc(100dvh-13rem)]" server changes={misses} note={misses.length > 0 ? misses.length : undefined} empty={`None over the last ${RANGE_LABEL[range]}.`} />;
}

export default async function DeliveryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession({ role: "read" });
  const params = await searchParams;
  const raw = params.range;
  const asked = Array.isArray(raw) ? raw[0] : raw;
  const range: Range = isRange(asked) ? asked : "30d";
  const scope = parseScope(params);
  const feed = listServers().length === 0 ? null : await loadDelivery(range, scope);

  return (
    <>
      <PageHeader
        title="Delivery"
        description="How the fleet ships: the four measures of DORA, from what the agents recorded."
        actions={
          feed && (
            <>
              <DeliveryScope range={range} scope={feed.scope} projects={feed.options.projects} services={feed.options.services} />
              <PillLinks label="Window" items={RANGES.map((r) => ({ href: deliveryHref(r, feed.scope), label: RANGE_LABEL[r], active: r === range }))} />
            </>
          )
        }
      />
      {feed === null ? (
        <EmptyState
          size="page"
          icon={<ICONS.delivery />}
          title="Nothing to measure yet"
          description="Deployments are recorded by a server's agent. Add a server to start measuring."
          actions={
            <Button variant="primary" asChild>
              <Link href="/servers/new">Add a server</Link>
            </Button>
          }
        />
      ) : (
        <WithAside
          aside={
            <Suspense key={deliveryHref(range, scope)} fallback={<Skeleton className="h-80 w-full rounded-xl" />}>
              <Misses range={range} scope={scope} />
            </Suspense>
          }
        >
          <PageBody>
            {feed.reports.some((r) => r.problem !== undefined) && (
              <div className="space-y-3">
                {feed.reports
                  .filter((r) => r.problem !== undefined)
                  .map((r) => (
                    <Callout key={r.server.id} tone="warning" title={`${r.server.name} is not counted`}>
                      {r.problem}
                    </Callout>
                  ))}
              </div>
            )}

            <Section title={`Over the last ${RANGE_LABEL[range]}`} description={scope.project ? `${scope.project}${scope.service ? ` / ${scope.service}` : ""}, on every server that holds it.` : "Every project, on every server that answered."}>
              <DeliveryMeasures fleet={feed.fleet} />
            </Section>

            {scope.project === undefined && <Today />}

            <Card>
              <CardHeader title="Outcomes" description={`${feed.fleet.deployments.total} finished deployment${feed.fleet.deployments.total === 1 ? "" : "s"}. Running, cancelled and blocked ones changed nothing and are not counted.`} />
              <CardBody>
                <OutcomeBar deployments={feed.fleet.deployments} />
              </CardBody>
            </Card>

            <Section title="Per server">
              <Card>
                <Table className="min-w-[44rem]">
                  <THead>
                    <TR>
                      <TH>Server</TH>
                      <TH className="text-right">Deployments</TH>
                      <TH className="text-right">Frequency</TH>
                      <TH className="text-right">Lead time</TH>
                      <TH className="text-right">Failure rate</TH>
                      <TH className="text-right">Restore</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {feed.reports.map((r) => (
                      <TR key={r.server.id}>
                        <TD>
                          <span className="flex items-center gap-2">
                            <ICONS.server className="size-4 text-faint" aria-hidden />
                            <RowLink href={serverHref(r.server.id)}>{r.server.name}</RowLink>
                          </span>
                        </TD>
                        {r.delivery === null ? (
                          <TD colSpan={5} className="text-muted">
                            {r.problem ?? "no answer"}
                          </TD>
                        ) : (
                          <>
                            <TD className="text-right font-mono text-xs tabular">
                              {r.delivery.deployments.succeeded} <span className="text-faint">/ {r.delivery.deployments.total}</span>
                            </TD>
                            <TD className="text-right font-mono text-xs tabular">{frequency(r.delivery.per_day)}</TD>
                            <TD className="text-right font-mono text-xs tabular">{duration(r.delivery.lead_time.median_seconds) ?? "—"}</TD>
                            <TD className="text-right font-mono text-xs tabular">{percent(r.delivery.change_failure_ratio) ?? "—"}</TD>
                            <TD className="text-right font-mono text-xs tabular">{duration(r.delivery.restore.median_seconds) ?? "—"}</TD>
                          </>
                        )}
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </Card>
            </Section>
          </PageBody>
        </WithAside>
      )}
    </>
  );
}
