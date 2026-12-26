import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const FILL: Record<Tone | "accent", string> = { success: "bg-success", warning: "bg-warning", danger: "bg-danger", info: "bg-info", muted: "bg-neutral", accent: "bg-accent" };
const STROKE: Record<Tone | "accent", string> = { success: "var(--success)", warning: "var(--warning)", danger: "var(--danger)", info: "var(--info)", muted: "var(--neutral)", accent: "var(--accent)" };

/**
 * One flat bar per hour, oldest first: an empty hour is a hairline, so a quiet day reads as quiet and not as missing. `tones`
 * colours a bar (an hour with errors in red); `titles` say each hour on hover.
 */
export function HourBars({ values, tone = "accent", tones, titles, height = 32, label, className }: { values: readonly number[]; tone?: Tone | "accent"; tones?: readonly (Tone | "accent" | undefined)[]; titles?: readonly string[]; height?: number; label: string; className?: string }) {
  const max = Math.max(0, ...values);
  return (
    <div role="img" aria-label={label} className={cn("flex items-end gap-[2px]", className)} style={{ height }}>
      {values.map((v, i) => (
        <div
          key={i}
          title={titles?.[i]}
          className={cn("flex-1 rounded-[2px]", v === 0 || max === 0 ? "bg-line-strong" : FILL[tones?.[i] ?? tone])}
          style={{ height: v === 0 || max === 0 ? 1 : `${Math.max(6, (v / max) * 100)}%` }}
        />
      ))}
    </div>
  );
}

/**
 * A level over time as a single line on a faint track: a trend, not a chart to read values from. A null is an hour with
 * nothing to measure (no request): the line breaks there instead of dropping to zero, and a lone value is a dot. `max` fixes
 * the scale (100 for a percentage).
 */
export function TrendLine({ values, max, tone = "accent", height = 20, label, className }: { values: readonly (number | null)[]; max?: number; tone?: Tone | "accent"; height?: number; label: string; className?: string }) {
  const width = 200;
  const pad = 2;
  const known = values.filter((v): v is number => v !== null);
  const top = max ?? Math.max(1, ...known);
  const y = (v: number) => height - pad - (Math.min(v, top) / top) * (height - pad * 2);
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  let d = "";
  const dots: { x: number; y: number }[] = [];
  values.forEach((v, i) => {
    if (v === null) return;
    const starts = i === 0 || values[i - 1] === null;
    const alone = starts && (i === values.length - 1 || values[i + 1] === null);
    if (alone) dots.push({ x: i * step, y: y(v) });
    else d += `${starts ? "M" : "L"}${(i * step).toFixed(1)},${y(v).toFixed(1)} `;
  });
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={label} className={cn("block w-full overflow-visible", className)} style={{ height }}>
      <line x1="0" x2={width} y1={height - pad} y2={height - pad} stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      {d && <path d={d} fill="none" stroke={STROKE[tone]} strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />}
      {dots.map((p) => (
        <line key={p.x} x1={p.x} x2={p.x} y1={p.y} y2={p.y} stroke={STROKE[tone]} strokeWidth="4" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
      ))}
    </svg>
  );
}
