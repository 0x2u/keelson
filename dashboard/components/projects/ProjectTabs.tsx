"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { FOCUS_RING } from "@/components/layout";
import { activeProjectTab, type ProjectTabView } from "@/lib/nav-core";
import { cn } from "@/lib/utils";

/**
 * The tab bar of a project: quiet text links (each tab is a page), the one the path is on underlined, a small count, a dot where something needs a look.
 * `?server=` (which server's copy of the project is shown) follows the operator from tab to tab.
 */
export function ProjectTabs({ project, tabs }: { project: string; tabs: ProjectTabView[] }) {
  const active = activeProjectTab(usePathname(), project);
  const server = useSearchParams().get("server");
  const query = server ? `?server=${encodeURIComponent(server)}` : "";
  return (
    <nav aria-label="Project" className="mb-8 flex gap-5 overflow-x-auto border-b">
      {tabs.map((t) => (
        <Link
          key={t.id}
          href={`${t.href}${query}`}
          aria-current={t.id === active ? "page" : undefined}
          className={cn("-mb-px flex items-center gap-1.5 rounded-sm border-b-2 py-2 text-sm whitespace-nowrap", FOCUS_RING, t.id === active ? "border-brand font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
        >
          {t.label}
          {t.count !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{t.count}</span>}
          {t.attention && (
            <>
              <span aria-hidden className="size-1.5 rounded-full bg-warning" />
              <span className="sr-only">needs a look</span>
            </>
          )}
        </Link>
      ))}
    </nav>
  );
}
