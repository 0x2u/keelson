"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { FEED_KIND_LABELS, KINDS, WINDOWS, filterHref, type ActivityFilter, type ActivityWindow, type FeedOptions } from "@/lib/activity-core";
import { FOCUS_RING } from "@/components/layout";
import { cn } from "@/lib/utils";

function Chip({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? "true" : undefined}
      className={cn(
        "rounded-sm px-1.5 py-1 text-sm underline-offset-4 transition-colors hover:text-foreground",
        FOCUS_RING,
        active ? "font-medium text-foreground underline decoration-brand decoration-2 underline-offset-[6px]" : "text-muted-foreground",
      )}
    >
      {children}
    </Link>
  );
}

const selectClass =
  cn("h-8 max-w-full min-w-0 rounded-md border bg-background px-2 text-sm text-foreground", FOCUS_RING);

/** A choice among what the feed holds; the current value stays offered when nothing in the window matches it any more. */
function Select({ label, all, value, values, onChange }: { label: string; all: string; value: string | undefined; values: string[]; onChange: (value: string | undefined) => void }) {
  const choices = value !== undefined && !values.includes(value) ? [value, ...values] : values;
  return (
    <label className="flex items-center gap-2 text-sm text-muted-foreground">
      {label}
      <select className={selectClass} value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">{all}</option>
        {choices.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
}

const WINDOW_LABELS: Record<ActivityWindow, string> = { "1h": "1 h", "24h": "24 h", "7d": "7 d" };

/** The feed's filters. Every choice is a URL: a chip is a link, a select goes to one, so a filtered feed can be shared and reloaded. */
export function ActivityFilters({ filter, options }: { filter: ActivityFilter; options: FeedOptions }) {
  const router = useRouter();
  return (
    <div className="space-y-2" data-testid="activity-filters">
      <nav aria-label="Kind" className="-mx-1.5 flex flex-wrap gap-x-1">
        <Chip href={filterHref(filter, { kind: undefined })} active={filter.kind === undefined}>
          All
        </Chip>
        {KINDS.map((k) => (
          <Chip key={k} href={filterHref(filter, { kind: k })} active={filter.kind === k}>
            {FEED_KIND_LABELS[k]}
          </Chip>
        ))}
      </nav>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          Server
          <select
            className={selectClass}
            value={filter.server ?? ""}
            onChange={(e) => router.push(filterHref(filter, { server: e.target.value || undefined }), { scroll: false })}
          >
            <option value="">All servers</option>
            {options.servers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <Select label="Project" all="All projects" value={filter.project} values={options.projects} onChange={(v) => router.push(filterHref(filter, { project: v }), { scroll: false })} />
        <Select label="Service" all="All services" value={filter.service} values={options.services} onChange={(v) => router.push(filterHref(filter, { service: v }), { scroll: false })} />
        <Select label="Person" all="Anyone" value={filter.actor} values={options.actors} onChange={(v) => router.push(filterHref(filter, { actor: v }), { scroll: false })} />
        <nav aria-label="Time window" className="flex items-center gap-x-1">
          {(Object.keys(WINDOWS) as ActivityWindow[]).map((w) => (
            <Chip key={w} href={filterHref(filter, { window: w })} active={filter.window === w}>
              {WINDOW_LABELS[w]}
            </Chip>
          ))}
        </nav>
        <Chip href={filterHref(filter, { failed: !filter.failed })} active={filter.failed}>
          Failed only
        </Chip>
      </div>
    </div>
  );
}
