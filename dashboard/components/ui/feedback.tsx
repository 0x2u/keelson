import { CircleAlertIcon, CircleCheckIcon, InfoIcon, LoaderCircleIcon, TriangleAlertIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Nothing to show yet: says why and what to do. `size="page"` fills a page (first run), the default sits inside a card or
 * a section.
 */
export function EmptyState({ icon, title, description, actions, size = "card", className }: { icon?: ReactNode; title: ReactNode; description?: ReactNode; actions?: ReactNode; size?: "card" | "page" | "row"; className?: string }) {
  if (size === "row") {
    return (
      <div className={cn("flex items-center gap-3 px-4 py-6 text-[13px] text-muted", className)}>
        {icon && <span className="text-faint [&_svg]:size-4">{icon}</span>}
        <span>{title}</span>
        {description && <span className="text-faint">{description}</span>}
        {actions && <span className="ml-auto flex gap-2">{actions}</span>}
      </div>
    );
  }
  return (
    <div className={cn("flex flex-col items-start justify-center", size === "page" ? "rounded-xl bg-surface px-8 py-14 shadow-card" : "px-4 py-10", className)}>
      {icon && <span className="mb-3 text-faint [&_svg]:size-5">{icon}</span>}
      <p className={cn("font-semibold text-fg", size === "page" ? "text-base" : "text-sm")}>{title}</p>
      {description && <div className="mt-1 max-w-lg text-[13px] leading-5 text-muted">{description}</div>}
      {actions && <div className="mt-4 flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const CALLOUT = {
  info: { box: "bg-info-soft/40 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--info)_30%,transparent)]", icon: "text-info-text", Icon: InfoIcon },
  success: { box: "bg-success-soft/40 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--success)_30%,transparent)]", icon: "text-success-text", Icon: CircleCheckIcon },
  warning: { box: "bg-warning-soft/40 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--warning)_30%,transparent)]", icon: "text-warning-text", Icon: TriangleAlertIcon },
  danger: { box: "bg-danger-soft/40 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--danger)_30%,transparent)]", icon: "text-danger-text", Icon: CircleAlertIcon },
  muted: { box: "bg-raised shadow-[inset_0_0_0_1px_var(--line)]", icon: "text-muted", Icon: InfoIcon },
} as const;

/** A message in the flow of a page: what is wrong (or worth knowing) and what to do. */
export function Callout({ tone = "info", title, children, actions, icon, className, role }: { tone?: keyof typeof CALLOUT; title?: ReactNode; children?: ReactNode; actions?: ReactNode; icon?: ReactNode; className?: string; role?: "alert" | "status" }) {
  const c = CALLOUT[tone];
  return (
    <div role={role ?? (tone === "danger" ? "alert" : undefined)} className={cn("flex items-start gap-3 rounded-lg px-3.5 py-3", c.box, className)}>
      <span className={cn("mt-0.5 shrink-0 [&_svg]:size-4", c.icon)}>{icon ?? <c.Icon />}</span>
      <div className="min-w-0 flex-1 text-[13px] leading-5">
        {title && <p className="font-medium text-fg">{title}</p>}
        {children && <div className={cn("text-muted [&_a]:font-medium [&_a]:text-fg [&_a]:underline [&_a]:underline-offset-4", title && "mt-0.5")}>{children}</div>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2 self-center">{actions}</div>}
    </div>
  );
}

export function Skeleton({ className, ...props }: ComponentProps<"div">) {
  return <div aria-hidden className={cn("skeleton h-4", className)} {...props} />;
}

export function Spinner({ className, label }: { className?: string; label?: string }) {
  return (
    <span role="status" className={cn("inline-flex items-center gap-2 text-[13px] text-muted", className)}>
      <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
      {label ?? <span className="sr-only">Loading</span>}
    </span>
  );
}

/** A thin bar that moves while something runs with no known end. */
export function Indeterminate({ className, label = "Working" }: { className?: string; label?: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-busy className={cn("relative h-0.5 w-full overflow-hidden rounded-full bg-accent-soft", className)}>
      <div className="absolute inset-y-0 w-1/3 animate-indeterminate rounded-full bg-accent" />
    </div>
  );
}

/** A page that is loading: the shape of a header and a few cards. Pages' loading.tsx use it (or a closer shape). */
export function PageSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-busy aria-label="Loading" className="space-y-8">
      <div className="flex items-center gap-4">
        <Skeleton className="size-11 rounded-xl" />
        <div className="space-y-2">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-6 w-56" />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24 rounded-xl" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-40 rounded-xl" />
      ))}
    </div>
  );
}
