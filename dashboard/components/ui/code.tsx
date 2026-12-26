"use client";

import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Copies a value from a menu, that closes on the press: a toast says it. */
export async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    toast.success("Copied", { description: value });
  } catch {
    toast.error("Could not copy: the browser refused clipboard access.");
  }
}

/** Copies a value (a digest, an id, a command). Confirms in place and to screen readers. */
export function CopyButton({ value, label = "Copy", className, size = "icon-xs" }: { value: string; label?: string; className?: string; size?: "icon-xs" | "icon-sm" }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Could not copy: the browser refused clipboard access.");
    }
  }
  return (
    <Button type="button" variant="ghost" size={size} onClick={copy} aria-label={copied ? "Copied" : label} title={copied ? "Copied" : label} className={className}>
      {copied ? <CheckIcon className="text-success-text" /> : <CopyIcon />}
      <span aria-live="polite" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </Button>
  );
}

/** A short technical value inline (a version, a host, a path). */
export function Code({ className, ...props }: ComponentProps<"code">) {
  return <code className={cn("rounded-sm bg-raised px-1 py-0.5 font-mono text-[12px] text-fg", className)} {...props} />;
}

/** A value on one line with its copy button (a digest, a token shown once, a URL). */
export function CopyField({ value, label, className, mask }: { value: string; label: string; className?: string; mask?: boolean }) {
  return (
    <div className={cn("flex h-9 min-w-0 items-center gap-1 rounded-md bg-sunken pr-1 pl-3 shadow-[inset_0_0_0_1px_var(--line-strong)]", className)}>
      <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-fg" title={mask ? undefined : value}>
        {mask ? "•".repeat(Math.min(value.length, 32)) : value}
      </code>
      <CopyButton value={value} label={`Copy ${label}`} />
    </div>
  );
}

/** A block of code or a command to run, with copy. `title` names it (a file, a shell). */
export function CodeBlock({ value, label, title, className, wrap = false, children }: { value: string; label: string; title?: ReactNode; className?: string; wrap?: boolean; children?: ReactNode }) {
  return (
    <div className={cn("group relative overflow-hidden rounded-xl bg-sunken shadow-[inset_0_0_0_1px_var(--line-strong)]", className)}>
      {title && (
        <div className="flex items-center justify-between gap-3 border-b px-4 py-2 text-xs text-muted">
          <span className="truncate font-mono">{title}</span>
          <CopyButton value={value} label={`Copy ${label}`} />
        </div>
      )}
      <pre className={cn("overflow-x-auto px-4 py-3 font-mono text-[12.5px] leading-6 text-fg", wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre", !title && "pr-12")}>{children ?? value}</pre>
      {!title && (
        <div className="absolute top-2 right-2 opacity-70 transition-opacity group-hover:opacity-100">
          <CopyButton value={value} label={`Copy ${label}`} />
        </div>
      )}
    </div>
  );
}

export function Kbd({ className, ...props }: ComponentProps<"kbd">) {
  return <kbd className={cn("inline-flex h-5 min-w-5 items-center justify-center rounded-sm px-1 font-mono text-[11px] leading-none text-muted shadow-[inset_0_0_0_1px_var(--line)]", className)} {...props} />;
}
