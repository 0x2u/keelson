import { StatusDot, StatusText } from "@/components/ui/badge";
import { Card, CardList, CardRow } from "@/components/ui/card";
import { RelativeTime } from "@/components/ui/time";
import { dayTone, type ComponentState, type PublicComponent, type PublicDay, type PublicStatus } from "@/lib/status-page-core";
import type { StatusView, Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";
import { formatIncident } from "@/lib/availability-core";

const STATE: Record<ComponentState, StatusView> = {
  up: { tone: "success", label: "Up" },
  down: { tone: "danger", label: "Down", live: true },
  unknown: { tone: "muted", label: "Not known" },
};

const BAR: Record<Tone, string> = { success: "bg-success", warning: "bg-warning", danger: "bg-danger", info: "bg-info", muted: "bg-line-strong" };

const dayText = (d: PublicDay) => `${d.date}: ${d.down === null ? "not recorded" : d.down === 0 ? "no downtime" : `down ${formatIncident(d.down)}`}`;

function Days({ component }: { component: PublicComponent }) {
  const bad = component.days.filter((d) => d.down !== null && d.down > 0);
  return (
    <div role="img" aria-label={bad.length === 0 ? "No downtime recorded in the last 30 days" : `Downtime on ${bad.length} of the last 30 days. ${bad.map(dayText).join(", ")}`} className="flex h-7 gap-[3px]">
      {component.days.map((d) => (
        <span key={d.date} title={dayText(d)} className={cn("flex-1 rounded-sm", BAR[dayTone(d)])} />
      ))}
    </div>
  );
}

/** The status page as its visitors see it. */
export function StatusPageView({ status }: { status: PublicStatus }) {
  return (
    <main id="main" className="mx-auto w-full max-w-2xl px-4 py-12 sm:py-16">
      <h1 className="text-2xl font-semibold break-words">{status.title}</h1>
      <Card className="mt-6 flex items-center gap-3 px-5 py-4">
        <StatusDot tone={status.overall.tone} className="size-3" />
        <p className="text-[15px] font-semibold">{status.overall.label}</p>
      </Card>
      {status.message && (
        <Card className="mt-4 px-5 py-4">
          <p className="text-sm leading-6 break-words whitespace-pre-line">{status.message}</p>
        </Card>
      )}

      <h2 className="mt-10 mb-3 text-sm font-semibold">Last 30 days</h2>
      <Card>
        <CardList className="border-t-0">
          {status.components.map((c, i) => (
            <li key={i} className="px-5 py-4">
              <div className="mb-3 flex items-baseline justify-between gap-4">
                <h3 className="min-w-0 truncate text-sm font-medium">{c.label}</h3>
                <span className="flex shrink-0 items-baseline gap-4">
                  {c.uptime && <span className="tabular text-[13px] text-muted">{c.uptime} up</span>}
                  <StatusText view={STATE[c.state]} />
                </span>
              </div>
              <Days component={c} />
            </li>
          ))}
        </CardList>
      </Card>

      <h2 className="mt-10 mb-3 text-sm font-semibold">Incidents</h2>
      <Card>
        {status.incidents.length === 0 ? (
          <p className="px-5 py-4 text-[13px] text-muted">None recorded in the last 30 days.</p>
        ) : (
          <CardList className="border-t-0">
            {status.incidents.map((i) => (
              <CardRow key={`${i.label} ${i.start}`} className="flex-wrap justify-between gap-y-1 text-[13px]">
                <span className="min-w-0 break-words">
                  <span className="font-medium">{i.label}</span> <span className="text-muted">went down <RelativeTime at={i.start} /></span>
                </span>
                <span className={cn("tabular", i.end === null ? "text-danger-text" : "text-muted")}>{i.end === null ? `down for ${i.length}` : `back after ${i.length}`}</span>
              </CardRow>
            ))}
          </CardList>
        )}
      </Card>
      <p className="mt-8 text-center text-xs text-faint">
        Checked <RelativeTime at={status.checkedAt} />. Days are in UTC.
      </p>
    </main>
  );
}
