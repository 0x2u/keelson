import type { ComponentProps, ReactNode } from "react";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

/** A section of a server page: a small heading in the ink colour, an optional action at its right, then the content. */
export function Section({ title, action, children, className }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn("space-y-2", className)}>
      <div className="flex min-h-6 items-baseline justify-between gap-3">
        <h2 className="text-sm font-medium">{title}</h2>
        {action && <div className="flex flex-wrap items-baseline justify-end gap-x-4 gap-y-1 text-sm">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** The one bordered container of a section: its rows are divided by hairlines. */
export function Ledger({ className, ...props }: ComponentProps<"ul">) {
  return <ul className={cn("divide-y overflow-hidden rounded-lg border bg-card text-sm", className)} {...props} />;
}

/** A row of a `Ledger`, about 40px tall. */
export function LedgerRow({ className, ...props }: ComponentProps<"li">) {
  return <li className={cn("flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2", className)} {...props} />;
}

/** A label and its value as one row of a definition list: the label at the left, muted, the value after it. */
export function Fact({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid min-h-10 grid-cols-[8rem_minmax(0,1fr)] items-center gap-x-4 px-4 py-2 text-sm sm:grid-cols-[11rem_minmax(0,1fr)]", className)}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** A definition list in the one bordered container, rows divided by hairlines. */
export function Facts({ className, ...props }: ComponentProps<"dl">) {
  return <dl className={cn("divide-y overflow-hidden rounded-lg border bg-card", className)} {...props} />;
}

const FILL: Record<Tone, string> = {
  success: "bg-foreground/55",
  info: "bg-foreground/55",
  muted: "bg-foreground/30",
  warning: "bg-warning",
  danger: "bg-destructive",
};

/** A thin neutral bar: it only takes a colour once it is over a threshold. The numbers beside it carry the meaning. */
export function Meter({ used, total, tone, label, className }: { used: number; total: number; tone: Tone; label: string; className?: string }) {
  const pct = total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : 0;
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} className={cn("h-1 w-full overflow-hidden rounded-full bg-muted", className)}>
      <div className={cn("h-full rounded-full", FILL[tone])} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** A text link of an action: the quiet kind, ink coloured, underlined on hover. */
export const TEXT_LINK = "rounded-sm font-medium underline-offset-4 hover:underline outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
