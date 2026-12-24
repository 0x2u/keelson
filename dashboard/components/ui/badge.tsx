import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import type { StatusView, Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

export const badgeVariants = cva(
  "inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap [&_svg]:size-3 [&_svg]:shrink-0",
  {
    variants: {
      tone: {
        success: "bg-success-soft text-success-text",
        warning: "bg-warning-soft text-warning-text",
        danger: "bg-danger-soft text-danger-text",
        info: "bg-info-soft text-info-text",
        muted: "bg-neutral-soft text-neutral-text",
        accent: "bg-accent-soft text-accent-text",
        outline: "text-muted shadow-[inset_0_0_0_1px_var(--line-strong)]",
      },
    },
    defaultVariants: { tone: "muted" },
  },
);

/** A small label: a kind, a count, a tag. For a state use StatusBadge. */
export function Badge({ className, tone, ...props }: ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" className={cn(badgeVariants({ tone }), className)} {...props} />;
}

const DOT: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  info: "bg-info",
  muted: "bg-neutral",
};

/**
 * The colour of a state as a dot. `live` (something in motion) adds a soft ripple; a dot never stands alone for a state that
 * matters: put the label beside it or in its `label` (read by screen readers and shown as a tooltip).
 */
export function StatusDot({ tone, live, label, className }: { tone: Tone; live?: boolean; label?: string; className?: string }) {
  return (
    <span className={cn("relative inline-flex size-2 shrink-0", className)} role={label ? "img" : undefined} aria-label={label} title={label} aria-hidden={label ? undefined : true}>
      {live && <span className={cn("absolute inset-0 animate-ping-soft rounded-full opacity-60", DOT[tone])} />}
      <span className={cn("relative inline-flex size-full rounded-full", DOT[tone])} />
    </span>
  );
}

/** A state from lib/status-core: dot and word in the state's tone. */
export function StatusBadge({ view, className }: { view: StatusView; className?: string }) {
  return (
    <span data-slot="status" data-tone={view.tone} className={cn(badgeVariants({ tone: view.tone }), "pl-2", className)}>
      <StatusDot tone={view.tone} live={view.live} className="size-1.5" />
      {view.label}
    </span>
  );
}

/** A state as dot + plain text (rows, dense tables). */
export function StatusText({ view, className }: { view: StatusView; className?: string }) {
  return (
    <span data-slot="status" data-tone={view.tone} className={cn("inline-flex items-center gap-2 text-[13px] whitespace-nowrap", className)}>
      <StatusDot tone={view.tone} live={view.live} />
      <span className={cn(view.tone === "muted" ? "text-muted" : "text-fg")}>{view.label}</span>
    </span>
  );
}
