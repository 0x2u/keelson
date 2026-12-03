import { duration, failureBand, frequency, frequencyBand, leadTimeBand, percent, restoreBand, type Band, type FleetDelivery } from "@/lib/delivery-core";
import { cn } from "@/lib/utils";

const BAND: Record<Band, { label: string; box: string; fill: string; level: number }> = {
  elite: { label: "Elite", box: "bg-success-soft text-success-text", fill: "bg-success", level: 4 },
  high: { label: "High", box: "bg-info-soft text-info-text", fill: "bg-info", level: 3 },
  medium: { label: "Medium", box: "bg-warning-soft text-warning-text", fill: "bg-warning", level: 2 },
  low: { label: "Low", box: "bg-danger-soft text-danger-text", fill: "bg-danger", level: 1 },
  unknown: { label: "Not measured", box: "bg-neutral-soft text-neutral-text", fill: "bg-neutral", level: 0 },
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One of the four measures: the number, the band it falls in (with a four-step gauge) and what it is made of. */
function Measure({ label, value, band, detail }: { label: string; value: string; band: Band; detail: string }) {
  const b = BAND[band];
  return (
    <div className="flex flex-col p-5" data-band={band}>
      <div className="text-[13px] font-medium text-muted">
        {label}
      </div>
      <p className={cn("mt-2 text-2xl leading-none font-semibold tabular", band === "unknown" ? "text-faint" : "text-fg")}>{value}</p>
      <div className="mt-4 flex items-center gap-3">
        <span className={cn("inline-flex h-5 items-center rounded-sm px-1.5 text-xs font-medium", b.box)}>{b.label}</span>
        <span aria-hidden className="flex flex-1 gap-1">
          {[1, 2, 3, 4].map((step) => (
            <span key={step} className={cn("h-1 flex-1 rounded-full", step <= b.level ? b.fill : "bg-line-strong")} />
          ))}
        </span>
      </div>
      <p className="mt-4 text-xs leading-5 text-muted">{detail}</p>
    </div>
  );
}

/**
 * The four numbers of DORA for the fleet, with the band each falls in (the published bands) and what each is made of:
 * a figure nobody can trace is a figure nobody believes.
 */
export function DeliveryMeasures({ fleet }: { fleet: FleetDelivery }) {
  const d = fleet.deployments;
  const failed = d.total - d.succeeded;
  return (
    <div className="grid gap-px overflow-hidden rounded-xl bg-line shadow-card sm:grid-cols-2 xl:grid-cols-4 [&>*]:bg-surface" data-testid="delivery-measures">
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
    </div>
  );
}

/** The finished deployments of the window by outcome, as one bar and its legend. */
export function OutcomeBar({ deployments }: { deployments: FleetDelivery["deployments"] }) {
  const parts = [
    { label: "Succeeded", n: deployments.succeeded, fill: "bg-success" },
    { label: "Rolled back", n: deployments.rolledBack, fill: "bg-warning" },
    { label: "Failed", n: deployments.failed, fill: "bg-danger" },
    { label: "Could not be restored", n: deployments.rollbackFailed, fill: "bg-danger/60" },
  ];
  const total = Math.max(1, deployments.total);
  return (
    <div>
      <div role="img" aria-label={parts.map((p) => `${p.label} ${p.n}`).join(", ")} className="flex h-2 w-full gap-0.5 overflow-hidden rounded-sm bg-sunken">
        {deployments.total === 0 ? null : parts.filter((p) => p.n > 0).map((p) => <span key={p.label} className={p.fill} style={{ width: `${(p.n / total) * 100}%` }} />)}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-muted">
        {parts.map((p) => (
          <li key={p.label} className="flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2 rounded-[3px]", p.fill)} />
            {p.label}
            <span className="font-medium text-fg tabular">{p.n}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
