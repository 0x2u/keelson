import type { ComponentProps, ReactNode } from "react";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

/** Label/value pairs. `columns` lays them out side by side on wide screens. */
export function Facts({ className, columns = 1, ...props }: ComponentProps<"dl"> & { columns?: 1 | 2 | 3 | 4 }) {
  return (
    <dl
      className={cn(
        "grid gap-x-8 gap-y-4",
        columns === 2 && "sm:grid-cols-2",
        columns === 3 && "sm:grid-cols-2 lg:grid-cols-3",
        columns === 4 && "sm:grid-cols-2 lg:grid-cols-4",
        className,
      )}
      {...props}
    />
  );
}

export function Fact({ label, children, className, hint }: { label: ReactNode; children: ReactNode; className?: string; hint?: ReactNode }) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-xs font-medium text-faint">{label}</dt>
      <dd className="mt-1 min-w-0 text-[13px] break-words text-fg">{children}</dd>
      {hint && <dd className="mt-0.5 text-xs text-muted">{hint}</dd>}
    </div>
  );
}

/** Label/value rows in a card: label at the left, value at the right, hairlines between. */
export function FactRows({ rows, className }: { rows: { label: ReactNode; value: ReactNode; key?: string }[]; className?: string }) {
  return (
    <dl className={cn("divide-y", className)}>
      {rows.map((r, i) => (
        <div key={r.key ?? i} className="flex items-baseline justify-between gap-6 py-2.5 first:pt-0 last:pb-0">
          <dt className="shrink-0 text-[13px] text-muted">{r.label}</dt>
          <dd className="min-w-0 truncate text-right text-[13px] text-fg">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

const FILL: Record<Tone, string> = { success: "bg-success", warning: "bg-warning", danger: "bg-danger", info: "bg-info", muted: "bg-neutral" };
const STROKE: Record<Tone | "accent", string> = { success: "var(--success)", warning: "var(--warning)", danger: "var(--danger)", info: "var(--info)", muted: "var(--neutral)", accent: "var(--accent)" };

/**
 * The class of a row of Stat cells: one block with hairlines between the cells (gap-px over the line colour), never a row
 * of identical cards.
 */
export const STAT_GROUP = "grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-line shadow-card lg:grid-cols-4 [&>*]:bg-surface";

/** A number that matters, with its label, an optional hint and an optional chart under it. Goes in a STAT_GROUP block. */
export function Stat({ label, value, unit, hint, tone, chart, className }: { label: ReactNode; value: ReactNode; unit?: ReactNode; hint?: ReactNode; tone?: Tone; chart?: ReactNode; className?: string }) {
  return (
    <div className={cn("relative flex min-w-0 flex-col overflow-hidden px-4 py-3.5", className)}>
      <div className="flex items-center gap-2 text-xs text-muted">
        {tone && <span className={cn("size-1.5 rounded-full", FILL[tone])} />}
        {label}
      </div>
      <div className="mt-1.5 flex items-baseline gap-1">
        <span className="tabular text-xl leading-7 font-semibold tracking-tight text-fg">{value}</span>
        {unit && <span className="text-[13px] text-muted">{unit}</span>}
      </div>
      {hint && <div className="mt-1 text-xs text-muted">{hint}</div>}
      {chart && <div className="-mx-4 -mb-4 mt-3">{chart}</div>}
    </div>
  );
}

/**
 * How full something is (disk, memory): a gauge, grey while the level is normal and in the tone of its state when it is not.
 * `limit` marks where normal ends, so that a level is read against its range. `label` is read by screen readers.
 */
export function Meter({ value, max = 100, tone, limit, label, className, size = "md" }: { value: number; max?: number; tone?: Tone; limit?: number; label: string; className?: string; size?: "sm" | "md" }) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const t: Tone = tone ?? (ratio >= 0.9 ? "danger" : ratio >= 0.75 ? "warning" : "success");
  // A level that is fine is only a level: grey, not a green light.
  const fill = t === "success" ? "bg-muted/70" : FILL[t];
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className={cn("relative w-full bg-raised-strong", size === "sm" ? "h-1.5" : "h-2", className)}>
      <div className={cn("h-full transition-[width] duration-500", fill)} style={{ width: `${ratio * 100}%` }} />
      {limit !== undefined && max > 0 && <span aria-hidden className="absolute -inset-y-0.5 w-px bg-fg/45" style={{ left: `${Math.min(1, limit / max) * 100}%` }} />}
    </div>
  );
}

function path(values: readonly number[], width: number, height: number, max: number, pad = 2): string {
  if (values.length === 0) return "";
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  return values.map((v, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(2)},${(height - pad - (max > 0 ? (v / max) * (height - pad * 2) : 0)).toFixed(2)}`).join(" ");
}

/**
 * A small line of values over time, with a soft fill under it. No axes: put the figure it stands for next to it. `max`
 * fixes the scale (100 for a percentage); otherwise the highest value is the top.
 */
export function Sparkline({ values, max, tone = "accent", height = 40, className, label }: { values: readonly number[]; max?: number; tone?: Tone | "accent"; height?: number; className?: string; label: string }) {
  const width = 240;
  const top = max ?? Math.max(1, ...values);
  const line = path(values, width, height, top);
  const gradient = `spark-${tone}`;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={label} className={cn("block h-10 w-full overflow-visible", className)} style={{ height }}>
      <defs>
        <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={STROKE[tone]} stopOpacity="0.16" />
          <stop offset="100%" stopColor={STROKE[tone]} stopOpacity="0" />
        </linearGradient>
      </defs>
      {values.length > 1 && (
        <>
          <path d={`${line} L${width},${height} L0,${height} Z`} fill={`url(#${gradient})`} />
          <path d={line} fill="none" stroke={STROKE[tone]} strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

/**
 * Bars over time (deployments per day, runs): one bar per value, `tones` colour each one (a failure in red). Labels go on
 * hover through `titles`.
 */
export function Bars({ values, tones, titles, height = 48, className, label }: { values: readonly number[]; tones?: readonly Tone[]; titles?: readonly string[]; height?: number; className?: string; label: string }) {
  const max = Math.max(1, ...values);
  return (
    <div role="img" aria-label={label} className={cn("flex items-end gap-[3px]", className)} style={{ height }}>
      {values.map((v, i) => (
        <div
          key={i}
          title={titles?.[i]}
          className={cn("min-h-[2px] flex-1 rounded-[3px] transition-[height] duration-500", v === 0 ? "bg-line-strong" : FILL[tones?.[i] ?? "info"])}
          style={{ height: `${v === 0 ? 2 : Math.max(8, (v / max) * 100)}%` }}
        />
      ))}
    </div>
  );
}

/** A row of small cells, oldest first (the last runs or deployments of something): a glance at its record. */
export function History({ items, className, label }: { items: readonly { tone: Tone; title: string }[]; className?: string; label: string }) {
  return (
    <div role="img" aria-label={label} className={cn("flex items-center gap-[3px]", className)}>
      {items.map((it, i) => (
        <span key={i} title={it.title} className={cn("h-4 w-1.5 rounded-[2px]", FILL[it.tone], it.tone === "muted" && "opacity-50")} />
      ))}
    </div>
  );
}
