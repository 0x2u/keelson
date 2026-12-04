import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";
import { VersionChip } from "@/components/kit/version";
import { Tooltip } from "@/components/ui/overlay";
import { versionOf } from "@/lib/image-ref-core";
import { cn } from "@/lib/utils";

// Small pieces the server pages share.

/** What serves, as a chip that is never cut: the tag of an image, or the version identifier as it is; the whole on hover. */
export function Version({ value, serving, className }: { value: string | undefined; serving?: boolean; className?: string }) {
  if (!value) return <span className={cn("text-xs text-faint", className)}>Not deployed</span>;
  const image = value.includes(":") || value.includes("/") || value.includes("@");
  const label = image ? versionOf(value) : value;
  return (
    <Tooltip content={<span className="font-mono break-all">{value}</span>}>
      <span tabIndex={0} className={cn("inline-flex max-w-full rounded-md align-middle outline-none focus-visible:ring-2 focus-visible:ring-accent", className)}>
        <VersionChip tag={label} serving={serving} className="max-w-full truncate" />
      </span>
    </Tooltip>
  );
}

/** A card that opens to show more: a title line with a summary at its right, the content under it. Native, works without script. */
export function Fold({ title, summary, children, className, testId, defaultOpen }: { title: ReactNode; summary?: ReactNode; children: ReactNode; className?: string; testId?: string; defaultOpen?: boolean }) {
  return (
    <details data-testid={testId} open={defaultOpen} className={cn("group rounded-xl bg-surface shadow-card", className)}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-xl px-5 py-3 outline-none select-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <span className="text-[14px] font-semibold text-fg">{title}</span>
          {summary && <span className="text-[13px] text-muted tabular">{summary}</span>}
        </span>
        <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-faint transition-transform group-open:rotate-180" />
      </summary>
      <div className="border-t">{children}</div>
    </details>
  );
}

/** A numbered step of a flow: its number in a ring, a title and what to do. */
export function Step({ n, title, children, last }: { n: number; title: ReactNode; children: ReactNode; last?: boolean }) {
  return (
    <li className="relative flex gap-4">
      {!last && <span aria-hidden className="absolute top-8 bottom-0 left-[13px] w-px bg-line-strong" />}
      <span className="relative flex size-7 shrink-0 items-center justify-center rounded-full bg-raised text-xs font-semibold text-fg shadow-[inset_0_0_0_1px_var(--line-strong)] tabular">{n}</span>
      <div className="min-w-0 flex-1 space-y-3 pb-8">
        <h3 className="pt-1 text-[14px] font-semibold text-fg">{title}</h3>
        {children}
      </div>
    </li>
  );
}

/** A short list of plain points (what a command does, what a server needs). */
export function Points({ items, className }: { items: readonly ReactNode[]; className?: string }) {
  return (
    <ul className={cn("space-y-1.5 text-[13px] leading-5 text-muted", className)}>
      {items.map((item, i) => (
        <li key={i} className="flex gap-2.5">
          <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-faint" />
          <span className="min-w-0">{item}</span>
        </li>
      ))}
    </ul>
  );
}
