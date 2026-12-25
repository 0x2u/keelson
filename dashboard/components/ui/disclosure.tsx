"use client";

import { ChevronDownIcon } from "lucide-react";
import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { cn } from "@/lib/utils";

const SUMMARY = "cursor-pointer list-none outline-none select-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden";

/**
 * A fold: a summary that opens what is under it. A native <details>, so the content is in the page from the start (and
 * found by the browser's search) and the keyboard works with nothing added. `card` holds its content; `section` is a bar with
 * the content under it, for cards of their own; `inline` is a line of text. `remember` names it: this browser keeps it as it
 * was left.
 */
export function Disclosure({
  summary,
  hint,
  children,
  className,
  contentClassName,
  defaultOpen,
  variant = "card",
  remember,
  ...props
}: Omit<ComponentProps<"details">, "children"> & { summary: ReactNode; hint?: ReactNode; children: ReactNode; contentClassName?: string; defaultOpen?: boolean; variant?: "card" | "section" | "inline"; remember?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const key = remember && `keelson.open.${remember}`;
  useEffect(() => {
    const kept = key ? window.localStorage.getItem(key) : null;
    if (ref.current && kept !== null) ref.current.open = kept === "1";
  }, [key]);
  const shared = {
    ref,
    open: defaultOpen,
    ...(key ? { onToggle: (e: { currentTarget: HTMLDetailsElement }) => window.localStorage.setItem(key, e.currentTarget.open ? "1" : "0") } : {}),
    ...props,
  };
  if (variant === "inline") {
    return (
      <details {...shared} className={cn("group/fold", className)}>
        <summary className={cn(SUMMARY, "inline-flex items-center gap-1.5 rounded-sm text-[13px] text-muted transition-colors hover:text-fg")}>
          <ChevronDownIcon aria-hidden className="size-4 -rotate-90 transition-transform group-open/fold:rotate-0" />
          {summary}
        </summary>
        <div className={cn("pt-4", contentClassName)}>{children}</div>
      </details>
    );
  }
  const card = variant === "card";
  return (
    <details {...shared} className={cn("group/fold", card && "rounded-xl bg-surface shadow-card", className)}>
      <summary className={cn(SUMMARY, "flex items-center justify-between gap-4 rounded-xl px-4 py-3", !card && "bg-surface shadow-card transition-colors hover:bg-raised")}>
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-fg">{summary}</span>
          {hint && <span className="mt-0.5 block text-[13px] leading-5 text-muted">{hint}</span>}
        </span>
        <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-faint transition-transform group-open/fold:rotate-180" />
      </summary>
      <div className={cn(card ? "border-t px-4 py-4" : "pt-3", contentClassName)}>{children}</div>
    </details>
  );
}
