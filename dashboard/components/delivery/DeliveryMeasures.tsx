import { duration, failureBand, frequency, frequencyBand, leadTimeBand, percent, restoreBand, type Band, type FleetDelivery } from "@/lib/delivery-core";
import { cn } from "@/lib/utils";

const BAND_LABEL: Record<Band, string> = { elite: "Elite", high: "High", medium: "Medium", low: "Low", unknown: "Not measured" };

/** One of the four measures: what it is, the number, the band it falls in, and what the number is made of. */
function Measure({ label, value, band, detail }: { label: string; value: string; band: Band; detail: string }) {
  return (
    <tr className="align-top">
      <th scope="row" className="py-3 pr-4 text-left font-medium whitespace-nowrap">
        {label}
      </th>
      <td className={cn("tabular py-3 pr-4 text-right font-mono whitespace-nowrap", band === "unknown" && "text-muted-foreground")}>{value}</td>
      <td className="py-3 pr-4 whitespace-nowrap text-muted-foreground">{BAND_LABEL[band]}</td>
      <td className="max-w-prose py-3 text-muted-foreground">{detail}</td>
    </tr>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The four numbers of DORA for the fleet, with the band each falls in. The bands are the published ones; what the
 * number is made of is said under it, because a figure nobody can trace is a figure nobody believes.
 */
export function DeliveryMeasures({ fleet }: { fleet: FleetDelivery }) {
  const d = fleet.deployments;
  const failed = d.total - d.succeeded;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[44rem] text-sm" data-testid="delivery-measures">
        <thead className="border-b text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="py-2 pr-4 font-medium">
              Measure
            </th>
            <th scope="col" className="py-2 pr-4 text-right font-medium">
              Value
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              Band
            </th>
            <th scope="col" className="py-2 font-medium">
              Made of
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
      <Measure
        label="Deployment frequency"
        value={frequency(fleet.perDay)}
        band={frequencyBand(fleet.perDay)}
        detail={`${plural(d.succeeded, "successful deployment")} over ${plural(Math.round(fleet.days), "day")}, across ${plural(fleet.reporting, "server")}.`}
      />
      <Measure
        label="Lead time for changes"
        value={duration(fleet.leadTime.medianSeconds) ?? "—"}
        band={leadTimeBand(fleet.leadTime.medianSeconds)}
        detail={
          fleet.leadTime.deployments === 0
            ? "Commit to production, over the deployments whose commit time the dashboard or the deploy action sent. None of them did."
            : `Median from commit to serving, over ${plural(fleet.leadTime.deployments, "deployment")} (${percent(fleet.leadTime.covered)} of the successful ones). 90th percentile ${duration(fleet.leadTime.p90Seconds) ?? "—"}.`
        }
      />
      <Measure
        label="Change failure rate"
        value={percent(fleet.changeFailureRatio) ?? "—"}
        band={failureBand(fleet.changeFailureRatio)}
        detail={d.total === 0 ? "No deployment finished in this window." : `${plural(failed, "deployment")} of ${d.total} did not leave the new version serving (${d.rolledBack} rolled back, ${d.failed} failed, ${d.rollbackFailed} could not be restored).`}
      />
      <Measure
        label="Time to restore service"
        value={duration(fleet.restore.medianSeconds) ?? "—"}
        band={restoreBand(fleet.restore.medianSeconds)}
        detail={
          fleet.restore.incidents === 0
            ? "No service went down in this window."
            : `Median of ${plural(fleet.restore.incidents, "outage")}${fleet.restore.ongoing > 0 ? ` (${fleet.restore.ongoing} still going)` : ""}; the longest was ${duration(fleet.restore.longestSeconds) ?? "—"}.`
        }
      />
        </tbody>
      </table>
    </div>
  );
}
