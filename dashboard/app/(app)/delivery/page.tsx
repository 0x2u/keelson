import Link from "next/link";
import type { Metadata } from "next";
import { DeliveryMeasures } from "@/components/delivery/DeliveryMeasures";
import { DeliveryScope } from "@/components/delivery/DeliveryScope";
import { PageHeader } from "@/components/page-header";
import { Notice } from "@/components/states";
import { FOCUS_RING } from "@/components/layout";
import { deliveryHref, duration, frequency, isRange, parseScope, percent, RANGES, type Range } from "@/lib/delivery-core";
import { loadDelivery } from "@/lib/delivery";
import { serverHref } from "@/lib/nav-core";
import { listServers } from "@/lib/servers";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Delivery" };

const RANGE_LABEL: Record<Range, string> = { "1d": "24 hours", "7d": "7 days", "30d": "30 days" };

export default async function DeliveryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const raw = params.range;
  const asked = Array.isArray(raw) ? raw[0] : raw;
  const range: Range = isRange(asked) ? asked : "30d";
  const servers = listServers();
  const scope = parseScope(params);
  const feed = servers.length === 0 ? null : await loadDelivery(range, scope);

  return (
    <>
      <PageHeader title="Delivery" />

      {feed === null ? (
        <p className="max-w-prose text-sm text-muted-foreground">
          Deployments are recorded by a server&apos;s agent. Add a server to start measuring.{" "}
          <Link href="/servers/new" className="font-medium text-foreground underline underline-offset-4">
            Add a server
          </Link>
        </p>
      ) : (
        <div className="space-y-8">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <nav aria-label="Window" className="-mx-1.5 flex flex-wrap gap-x-1">
              {RANGES.map((r) => (
                <Link
                  key={r}
                  href={deliveryHref(r, feed.scope)}
                  aria-current={r === range ? "true" : undefined}
                  className={cn(
                    "rounded-sm px-1.5 py-1 text-sm underline-offset-4 transition-colors hover:text-foreground",
                    FOCUS_RING,
                    r === range ? "font-medium text-foreground underline decoration-brand decoration-2 underline-offset-[6px]" : "text-muted-foreground",
                  )}
                >
                  {RANGE_LABEL[r]}
                </Link>
              ))}
            </nav>
            <DeliveryScope range={range} scope={feed.scope} projects={feed.options.projects} services={feed.options.services} />
          </div>

          {feed.reports
            .filter((r) => r.problem !== undefined)
            .map((r) => (
              <Notice key={r.server.id} tone="warning" title={`${r.server.name} is not counted`}>
                {r.problem}
              </Notice>
            ))}

          <section aria-labelledby="measures" className="space-y-2">
            <h2 id="measures" className="text-sm font-medium">
              Over the last {RANGE_LABEL[range]}
            </h2>
            <DeliveryMeasures fleet={feed.fleet} />
          </section>

          <section className="space-y-3">
            <h2 className="text-sm font-medium">Per server</h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead className="border-b text-left text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Server
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Deployments
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Frequency
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Lead time
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Failure rate
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Restore
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {feed.reports.map((r) => (
                    <tr key={r.server.id}>
                      <th scope="row" className="py-2.5 pr-4 text-left font-medium">
                        <Link href={serverHref(r.server.id)} className="underline-offset-4 hover:underline">
                          {r.server.name}
                        </Link>
                      </th>
                      {r.delivery === null ? (
                        <td colSpan={5} className="py-2.5 text-muted-foreground">
                          {r.problem ?? "no answer"}
                        </td>
                      ) : (
                        <>
                          <td className="tabular py-2.5 pr-4 font-mono">
                            {r.delivery.deployments.succeeded} / {r.delivery.deployments.total}
                          </td>
                          <td className="tabular py-2.5 pr-4 font-mono">{frequency(r.delivery.per_day)}</td>
                          <td className="tabular py-2.5 pr-4 font-mono">{duration(r.delivery.lead_time.median_seconds) ?? "—"}</td>
                          <td className="tabular py-2.5 pr-4 font-mono">{percent(r.delivery.change_failure_ratio) ?? "—"}</td>
                          <td className="tabular py-2.5 pr-4 font-mono">{duration(r.delivery.restore.median_seconds) ?? "—"}</td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
