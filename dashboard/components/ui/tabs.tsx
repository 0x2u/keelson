"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Tabs as TabsPrimitive } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface TabLink {
  href: string;
  label: ReactNode;
  icon?: ReactNode;
  count?: number;
  /** Something under this tab needs a look: a dot. */
  attention?: "warning" | "danger";
  /** Overrides the match on the path (for tabs that differ by query). */
  active?: boolean;
}

const UNDERLINE = "relative flex h-10 items-center gap-2 px-0.5 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:text-fg";

/**
 * Tabs that are pages (each has an address). The current one is the longest href the path starts with; `?` parts of an
 * href must match too. Scrolls sideways on narrow screens.
 */
export function TabLinks({ tabs, label, className }: { tabs: TabLink[]; label: string; className?: string }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const current = currentTab(tabs, pathname, search);
  return (
    <nav aria-label={label} className={cn("no-scrollbar -mb-px flex items-center gap-6 overflow-x-auto", className)}>
      {tabs.map((t) => {
        const on = t.active ?? t.href === current;
        return (
          <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className={cn(UNDERLINE, on ? "text-fg" : "text-muted hover:text-fg")}>
            {t.icon && <span className={cn("[&_svg]:size-4", on ? "text-accent-text" : "text-faint")}>{t.icon}</span>}
            {t.label}
            {t.count !== undefined && <span className="tabular text-xs text-faint">{t.count}</span>}
            {t.attention && <span aria-label="Needs a look" className={cn("size-1.5 rounded-full", t.attention === "danger" ? "bg-danger" : "bg-warning")} />}
            <span aria-hidden className={cn("absolute inset-x-0 -bottom-px h-0.5 rounded-full transition-colors", on ? "bg-accent" : "bg-transparent")} />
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
  return <TabsPrimitive.List className={cn("no-scrollbar mb-5 flex items-center gap-6 overflow-x-auto border-b", className)} {...props} />;
}

export function TabsTrigger({ className, children, ...props }: ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger className={cn(UNDERLINE, "group -mb-px text-muted hover:text-fg data-[state=active]:text-fg", className)} {...props}>
      {children}
      <span aria-hidden className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-transparent group-data-[state=active]:bg-accent" />
    </TabsPrimitive.Trigger>
  );
}

export function TabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content className={cn("outline-none data-[state=active]:animate-fade-in", className)} {...props} />;
}

/** Pills that are pages (an environment switch, a range in the address). */
export function PillLinks({ items, label, className }: { items: { href: string; label: ReactNode; active: boolean; dot?: ReactNode }[]; label: string; className?: string }) {
  return (
    <nav aria-label={label} className={cn("inline-flex flex-wrap items-center gap-0.5 rounded-lg bg-sunken p-0.5 shadow-[inset_0_0_0_1px_var(--line)]", className)}>
      {items.map((i) => (
        <Link
          key={i.href}
          href={i.href}
          aria-current={i.active ? "page" : undefined}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap transition-all outline-none focus-visible:ring-2 focus-visible:ring-accent",
            i.active ? "bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.2),0_0_0_1px_var(--line-strong)]" : "text-muted hover:text-fg",
          )}
        >
          {i.dot}
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
