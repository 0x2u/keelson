"use client";

import { CircleAlertIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { KIND_ICONS } from "@/components/activity/kinds";
import { Card } from "@/components/ui/card";
import { FEED_KIND_LABELS, KINDS, WINDOWS, filterHref, type ActivityFilter, type ActivityWindow, type FeedOptions } from "@/lib/activity-core";
import { cn } from "@/lib/utils";

const CHIP = "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent [&_svg]:size-3.5";

/** A filter that is a link: on or off, and the address it goes to. */
function Chip({ href, active, children, className }: { href: string; active: boolean; children: ReactNode; className?: string }) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? "true" : undefined}
      className={cn(CHIP, active ? "bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.2),0_0_0_1px_var(--line-strong)]" : "text-muted hover:text-fg", className)}
    >
      {children}
    </Link>
  );
}

const SELECT =
  "h-8 max-w-full min-w-0 cursor-pointer appearance-none rounded-lg bg-sunken bg-no-repeat pr-8 pl-3 text-[13px] text-fg shadow-[inset_0_0_0_1px_var(--line-strong)] outline-none transition-shadow hover:shadow-[inset_0_0_0_1px_var(--faint)] focus-visible:shadow-[inset_0_0_0_1px_var(--accent),0_0_0_3px_var(--accent-soft)]";
/** The chevron of the selects, drawn in the faint text colour of either theme. */
const CHEVRON = { backgroundImage: "linear-gradient(45deg, transparent 50%, var(--faint) 50%), linear-gradient(135deg, var(--faint) 50%, transparent 50%)", backgroundPosition: "calc(100% - 15px) 55%, calc(100% - 10px) 55%", backgroundSize: "5px 5px, 5px 5px" };

/** A choice among what the feed holds; the current value stays offered when nothing in the window matches it any more. */
function Choice({ label, all, value, choices, onChange }: { label: string; all: string; value: string | undefined; choices: { value: string; label: string }[]; onChange: (value: string | undefined) => void }) {
  const list = value !== undefined && !choices.some((c) => c.value === value) ? [{ value, label: value }, ...choices] : choices;
  return (
    <label className="flex min-w-0 items-center gap-2 text-xs font-medium text-faint">
      <span className="shrink-0">{label}</span>
      <select className={SELECT} style={CHEVRON} value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">{all}</option>
        {list.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </label>
  );
}

const WINDOW_LABELS: Record<ActivityWindow, string> = { "1h": "1 h", "24h": "24 h", "7d": "7 d" };

/** The feed's filters. Every choice is an address: a chip is a link, a select goes to one, so a filtered feed can be shared and reloaded. */
export function ActivityFilters({ filter, options }: { filter: ActivityFilter; options: FeedOptions }) {
  const router = useRouter();
  const go = (change: Partial<ActivityFilter>) => router.push(filterHref(filter, change), { scroll: false });
  const asChoices = (values: string[]) => values.map((v) => ({ value: v, label: v }));
  return (
    <Card className="p-2" data-testid="activity-filters">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="Kind" className="no-scrollbar -m-0.5 flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg bg-sunken p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
          <Chip href={filterHref(filter, { kind: undefined })} active={filter.kind === undefined}>
            All
          </Chip>
          {KINDS.map((k) => {
            const Icon = KIND_ICONS[k];
            return (
              <Chip key={k} href={filterHref(filter, { kind: k })} active={filter.kind === k}>
                <Icon aria-hidden />
                {FEED_KIND_LABELS[k]}
              </Chip>
            );
          })}
        </nav>
        <div className="flex items-center gap-2">
          <nav aria-label="Time window" className="flex items-center gap-0.5 rounded-lg bg-sunken p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
            {(Object.keys(WINDOWS) as ActivityWindow[]).map((w) => (
              <Chip key={w} href={filterHref(filter, { window: w })} active={filter.window === w}>
                {WINDOW_LABELS[w]}
              </Chip>
            ))}
          </nav>
          <Chip
            href={filterHref(filter, { failed: !filter.failed })}
            active={filter.failed}
            className={cn("shadow-[inset_0_0_0_1px_var(--line-strong)]", filter.failed && "bg-danger-soft text-danger-text shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--danger)_35%,transparent)]")}
          >
            <CircleAlertIcon aria-hidden />
            Failed only
          </Chip>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 border-t px-1.5 pt-2.5 pb-0.5">
        <Choice label="Server" all="All servers" value={filter.server} choices={options.servers.map((s) => ({ value: s.id, label: s.name }))} onChange={(v) => go({ server: v })} />
        <Choice label="Project" all="All projects" value={filter.project} choices={asChoices(options.projects)} onChange={(v) => go({ project: v })} />
        <Choice label="Service" all="All services" value={filter.service} choices={asChoices(options.services)} onChange={(v) => go({ service: v })} />
        <Choice label="Person" all="Anyone" value={filter.actor} choices={asChoices(options.actors)} onChange={(v) => go({ actor: v })} />
      </div>
    </Card>
  );
}
