"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Tabs as TabsPrimitive } from "radix-ui";
import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { SEGMENT, SEGMENTS, segmentTone } from "@/components/ui/segments";
import { cn } from "@/lib/utils";

export interface TabLink {
  href: string;
  label: string;
  /** For the lists that show one (the sidebar). */
  icon?: ReactNode;
  count?: number;
  /** Something under this tab needs a look: a dot. */
  attention?: "warning" | "danger";
  /** Overrides the match on the path (for tabs that differ by query). */
  active?: boolean;
}

/**
 * Tabs that are pages (each has an address). The current one is the longest href the path starts with; `?` parts of an
 * href must match too. Scrolls sideways on narrow screens.
 */
export function TabLinks({ tabs, label, className }: { tabs: TabLink[]; label: string; className?: string }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const current = currentTab(tabs, pathname, search);
  const row = useRef<HTMLElement>(null);
  // On a narrow screen the current tab may be past the edge: bring it to the middle of the row (the page itself stays put).
  useEffect(() => {
    const el = row.current;
    const on = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (el && on) el.scrollLeft = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2;
  }, [current]);
  return (
    <nav ref={row} aria-label={label} className={cn("no-scrollbar relative flex gap-5 overflow-x-auto shadow-[inset_0_-1px_0_var(--line)]", className)}>
      {tabs.map((t) => {
        const on = t.active ?? t.href === current;
        return (
          <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className={cn(
              "inline-flex h-9 shrink-0 items-center gap-1.5 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset",
              on ? "text-fg shadow-[inset_0_-2px_0_var(--fg)]" : "text-muted hover:text-fg",
            )}
          >
            {t.label}
            {t.count !== undefined && <span className="tabular text-xs text-faint">{t.count}</span>}
            {t.attention && <span role="img" aria-label="Needs a look" className={cn("size-1.5 rounded-full", t.attention === "danger" ? "bg-danger" : "bg-warning")} />}
          </Link>
        );
      })}
    </nav>
  );
}

function currentTab(tabs: TabLink[], pathname: string, search: URLSearchParams): string | null {
  let best: { href: string; score: number } | null = null;
  for (const t of tabs) {
    const [path, query] = t.href.split("?");
    const exact = pathname === path;
    const prefix = path !== "/" && pathname.startsWith(`${path}/`);
    if (!exact && !prefix) continue;
    if (query) {
      const want = new URLSearchParams(query);
      let ok = true;
      want.forEach((v, k) => {
        if (search.get(k) !== v) ok = false;
      });
      if (!ok) continue;
    }
    const score = path.length * 2 + (exact ? 1 : 0) + (query ? 1 : 0);
    if (!best || score > best.score) best = { href: t.href, score };
  }
  return best?.href ?? null;
}

// --- Tabs inside a page (no address): radix tabs with the same look. --------------------------------------------------

export const Tabs = TabsPrimitive.Root;

export function TabsList({ className, ...props }: ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List className={cn(SEGMENTS, "mb-5", className)} {...props} />;
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof TabsPrimitive.Trigger>) {
  return <TabsPrimitive.Trigger className={cn(SEGMENT, "text-muted hover:text-fg data-[state=active]:bg-knob data-[state=active]:text-fg data-[state=active]:shadow-knob", className)} {...props} />;
}

export function TabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content className={cn("outline-none data-[state=active]:animate-fade-in", className)} {...props} />;
}

/** Pills that are pages (an environment switch, a range in the address). */
export function PillLinks({ items, label, className }: { items: { href: string; label: ReactNode; active: boolean; dot?: ReactNode }[]; label: string; className?: string }) {
  return (
    <nav aria-label={label} className={cn(SEGMENTS, className)}>
      {items.map((i) => (
        <Link key={i.href} href={i.href} aria-current={i.active ? "page" : undefined} className={cn(SEGMENT, segmentTone(i.active))}>
          {i.dot}
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
