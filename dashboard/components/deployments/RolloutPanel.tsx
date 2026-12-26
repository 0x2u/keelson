import { ArrowRightIcon } from "lucide-react";
import { PhaseBar } from "@/components/deployments/PhaseBar";
import { Version } from "@/components/deployments/Version";
import { StatusBadge, StatusDot, StatusText } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import type { CheckView, RolloutView, SlotView } from "@/lib/rollout-view-core";
import { seconds } from "@/lib/rollout-view-core";
import { cn } from "@/lib/utils";

function Slot({ slot }: { slot: SlotView }) {
  const gets = slot.share > 0;
  return (
    <div data-slot-key={slot.key} className={cn("min-w-0 flex-1 rounded-lg border bg-surface px-4 py-3", gets && "border-success/60 shadow-[0_0_0_1px_color-mix(in_oklab,var(--success)_35%,transparent)]")}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium tracking-wide text-muted uppercase">{slot.title}</span>
        <StatusBadge view={slot.view} />
      </div>
      <p className="mt-2 truncate font-mono text-[13px] text-fg" title={slot.container}>
        {slot.container}
      </p>
      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted">
        <Version value={slot.version} />
        {slot.replicas !== undefined ? <span className="tabular">{slot.replicas} replicas</span> : slot.port !== undefined && <span className="font-mono tabular">port {slot.port}</span>}
      </div>
      <p className={cn("mt-2 text-xs tabular", gets ? "text-success-text" : "text-faint")}>{gets ? `${slot.share}% of the traffic` : "No traffic"}</p>
    </div>
  );
}

function Checks({ checks }: { checks: readonly CheckView[] }) {
  return (
    <ul className="space-y-1.5">
      {checks.map((c) => (
        <li key={c.name} className="flex min-w-0 items-baseline gap-2 text-xs">
          <StatusDot tone={c.view.tone} live={c.view.live} label={c.view.label} className="translate-y-px" />
          <span className="shrink-0 font-mono text-fg">{c.name}</span>
          {c.last && <span className="min-w-0 truncate text-muted" title={c.last}>{c.last}</span>}
          <span className="ml-auto shrink-0 text-faint tabular">{c.attempts === 1 ? "1 look" : `${c.attempts} looks`}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The roll out of a container deployment as the agent recorded it: the previous and the new container side by side with
 * their state and share of the traffic, the new container's health checks, the canary steps, the drain and the soak with
 * their progress, and the transitions with their times. The page reads it again each time the agent says the deployment
 * moved; the bars follow the clock in between.
 */
export function RolloutPanel({ view }: { view: RolloutView }) {
  const [previous, next] = view.slots.length === 2 ? view.slots : [undefined, view.slots[0]];
  return (
    <Card>
      <CardHeader title="Containers" description={view.traffic.label} actions={<span className="text-xs text-muted">{view.strategy}</span>} />
      <CardBody className="space-y-5">
        <div className="flex flex-col items-stretch gap-3 md:flex-row md:items-center">
          {previous && <Slot slot={previous} />}
          {previous && (
            <div className="flex shrink-0 flex-col items-center gap-1 text-xs text-muted tabular" aria-label={view.traffic.label}>
              <div className="flex h-1.5 w-24 overflow-hidden rounded-full bg-raised shadow-[inset_0_0_0_1px_var(--line)]">
                <span className="bg-success/50" style={{ width: `${previous.share}%` }} />
                <span className="bg-success" style={{ width: `${next.share}%` }} />
              </div>
              <span className="flex items-center gap-1">
                {previous.share}% <ArrowRightIcon aria-hidden className="size-3" /> {next.share}%
              </span>
            </div>
          )}
          <Slot slot={next} />
        </div>

        {view.health && (
          <section aria-label="Health checks" className="space-y-2 border-t pt-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h3 className="text-[13px] font-medium text-fg">Health checks</h3>
              <StatusText view={view.health.view} />
              <span className="text-xs text-muted tabular">
                {view.health.passed} of {view.health.needed} passed · each within {seconds(view.health.timeoutSeconds)}
              </span>
            </div>
            <Checks checks={view.health.checks} />
          </section>
        )}

        {view.phases.length > 0 && (
          <section aria-label="Canary, drain and soak" className="space-y-3 border-t pt-4">
            {view.phases.map((p) => (
              <div key={p.key} className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h3 className="w-24 text-[13px] font-medium text-fg">{p.label}</h3>
                  <StatusText view={p.view} />
                  {p.note && <span className={cn("min-w-0 truncate text-xs", p.view.tone === "danger" ? "text-danger-text" : "text-muted")}>{p.note}</span>}
                </div>
                <PhaseBar phase={p} />
                {p.checks.length > 0 && p.startedAt && <Checks checks={p.checks} />}
              </div>
            ))}
          </section>
        )}

        {view.timeline.length > 0 && (
          <section aria-label="Transitions" className="border-t pt-4">
            <h3 className="mb-2 text-[13px] font-medium text-fg">What happened</h3>
            <ol className="space-y-1">
              {view.timeline.map((t, i) => (
                <li key={`${t.at}-${i}`} className="grid grid-cols-[4.5rem_auto_1fr] items-baseline gap-2 text-xs">
                  <time dateTime={t.at} title={t.at} className="text-right font-mono text-faint tabular">
                    {t.offset}
                  </time>
                  <StatusDot tone={t.tone} className="translate-y-px" />
                  <span className="min-w-0">
                    <span className="text-fg">{t.label}</span>
                    {t.detail && <span className="block break-words text-muted">{t.detail}</span>}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        )}

        {view.outcome && (
          <p className="flex items-center gap-2 border-t pt-4 text-[13px] text-fg">
            <StatusDot tone={view.outcome.tone} />
            {view.outcome.label}
          </p>
        )}
      </CardBody>
    </Card>
  );
}
