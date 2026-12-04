import {
  ArchiveIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  CloudIcon,
  ContainerIcon,
  HeartPulseIcon,
  KeyRoundIcon,
  MailIcon,
  MessageSquareIcon,
  SendIcon,
  VariableIcon,
  WebhookIcon,
  type LucideIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { StatusBadge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import type { StatusView } from "@/lib/status-core";
import { cn } from "@/lib/utils";

// Small pieces the connection and integration surfaces share: the mark of a type, an outside link, numbered steps and a
// disclosure. The icon of a type is only a look: a type the agent adds later falls back to the plug, its form needs nothing.

/** GitHub's mark (lucide has no brand icons). */
export function GithubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden className={cn("size-4", className)}>
      <path d="M8 0C3.58 0 0 3.58 0 8a8 8 0 0 0 5.47 7.59c.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

const TYPE_ICONS: Record<string, LucideIcon> = {
  telegram: SendIcon,
  discord: MessageSquareIcon,
  webhook: WebhookIcon,
  heartbeat: HeartPulseIcon,
  s3: ArchiveIcon,
  registry: ContainerIcon,
  smtp: MailIcon,
  cloudflare: CloudIcon,
  variables: VariableIcon,
  token: KeyRoundIcon,
};

/** The mark of a connection type. */
export function TypeIcon({ type, className, size = "md" }: { type: string; className?: string; size?: "sm" | "md" }) {
  const Icon = TYPE_ICONS[type] ?? ICONS.connection;
  return <Icon aria-hidden className={cn("shrink-0 text-faint", size === "sm" ? "size-3.5" : "size-4", className)} />;
}

/** "telegram/ops": the type quiet, the name in front. */
export function ConnectionName({ refText, className }: { refText: string; className?: string }) {
  const at = refText.indexOf("/");
  if (at < 0) return <span className={cn("font-mono", className)}>{refText}</span>;
  return (
    <span className={cn("font-mono", className)}>
      <span className="text-faint">{refText.slice(0, at + 1)}</span>
      <span className="text-fg">{refText.slice(at + 1)}</span>
    </span>
  );
}

/** A link that leaves the dashboard (GitHub, Cloudflare): a new tab, no referrer. */
export function ExternalLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className={cn("inline-flex items-center gap-0.5 font-medium text-accent-text underline-offset-4 hover:underline", className)}>
      {children}
      <ArrowUpRightIcon aria-hidden className="size-3.5" />
    </a>
  );
}

/** Numbered steps, each a sentence (or more). */
export function Steps({ children, className }: { children: ReactNode; className?: string }) {
  return <ol className={cn("grid gap-3 [counter-reset:step]", className)}>{children}</ol>;
}

export function Step({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <li className={cn("relative pl-8 text-[13px] leading-5 text-muted [counter-increment:step] before:absolute before:top-0 before:left-0 before:flex before:size-5 before:items-center before:justify-center before:rounded-full before:bg-raised before:font-mono before:text-[11px] before:text-fg before:shadow-[inset_0_0_0_1px_var(--line-strong)] before:content-[counter(step)]", className)}>
      {children}
    </li>
  );
}

/** Words that name something in GitHub's or Cloudflare's own screens. */
export function Term({ children }: { children: ReactNode }) {
  return <span className="font-medium text-fg">{children}</span>;
}

/**
 * A fold: a summary that opens what is under it. A native <details>, so the content is in the page from the start (and
 * found by the browser's search) and the keyboard works with nothing added.
 */
export function Disclosure({ summary, hint, children, className, contentClassName, defaultOpen, variant = "card", ...props }: Omit<ComponentProps<"details">, "children"> & { summary: ReactNode; hint?: ReactNode; children: ReactNode; contentClassName?: string; defaultOpen?: boolean; variant?: "card" | "inline" }) {
  if (variant === "inline") {
    return (
      <details className={cn("group/fold", className)} open={defaultOpen} {...props}>
        <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-sm text-[13px] text-muted transition-colors outline-none select-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
          <ChevronDownIcon aria-hidden className="size-4 -rotate-90 transition-transform group-open/fold:rotate-0" />
          {summary}
        </summary>
        <div className={cn("pt-4", contentClassName)}>{children}</div>
      </details>
    );
  }
  return (
    <details className={cn("group/fold rounded-xl bg-surface shadow-card", className)} open={defaultOpen} {...props}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-xl px-5 py-4 outline-none select-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-[15px] font-semibold text-fg">{summary}</span>
          {hint && <span className="mt-0.5 block text-[13px] leading-5 text-muted">{hint}</span>}
        </span>
        <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-faint transition-transform group-open/fold:rotate-180" />
      </summary>
      <div className={cn("border-t px-5 py-5", contentClassName)}>{children}</div>
    </details>
  );
}

/**
 * A service this dashboard talks to (GitHub, Cloudflare, the manual GitHub parts): its mark, its name with where it stands,
 * what it is for, then its content and a bar of actions.
 */
export function IntegrationCard({
  title,
  status,
  description,
  children,
  footer,
  className,
  ...rest
}: Omit<ComponentProps<"div">, "title"> & { title: ReactNode; status: StatusView; description: ReactNode; footer?: ReactNode }) {
  return (
    <Card className={cn("overflow-hidden", className)} data-status={status.tone} {...rest}>
      <div className="flex flex-wrap items-start gap-4 px-5 pt-5 pb-4 sm:px-6">
        <div className="min-w-0 flex-1 basis-60">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-base font-semibold text-fg">{title}</h2>
            <StatusBadge view={status} />
          </div>
          <div className="mt-1 max-w-3xl text-[13px] leading-5 text-muted">{description}</div>
        </div>
      </div>
      <div className="grid gap-5 px-5 pb-5 sm:px-6">{children}</div>
      {footer && <div className="flex flex-wrap items-center gap-2 border-t bg-raised/40 px-5 py-3 sm:px-6">{footer}</div>}
    </Card>
  );
}

/** A panel inside a card: sunken, for steps, lists and values to copy. */
export function Panel({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("rounded-xl bg-sunken/60 p-4 shadow-[inset_0_0_0_1px_var(--line)]", className)} {...props} />;
}
