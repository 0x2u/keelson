"use client";

import { BlocksIcon, DatabaseBackupIcon, GlobeIcon, LayoutGridIcon, ListChecksIcon, TimerResetIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ICONS } from "@/components/ui/icons";
import { SETTINGS_TABS, activeSettingsTab, type SettingsTabId } from "@/lib/settings-nav-core";
import { cn } from "@/lib/utils";

const ICON: Record<SettingsTabId, LucideIcon> = {
  overview: LayoutGridIcon,
  security: ICONS.security,
  "api-tokens": ICONS.secret,
  connections: ICONS.connection,
  integrations: BlocksIcon,
  notifications: ICONS.notification,
  retention: TimerResetIcon,
  capabilities: ListChecksIcon,
  address: GlobeIcon,
  backup: DatabaseBackupIcon,
};

/**
 * The pages of Settings: a sticky column at the left on wide screens, a row that scrolls sideways on narrow ones. The current
 * page is marked. `pathname` is for tests; the page reads its own.
 */
export function SettingsNav({ pathname }: { pathname?: string }) {
  const current = usePathname();
  const active = activeSettingsTab(pathname ?? current ?? "");
  return (
    <nav aria-label="Settings sections" className="no-scrollbar -mx-4 overflow-x-auto px-4 md:-mx-8 md:px-8 lg:sticky lg:top-28 lg:mx-0 lg:self-start lg:overflow-visible lg:px-0">
      <p className="mb-2 hidden px-2.5 text-xs font-medium text-faint lg:block">Settings</p>
      <ul className="flex gap-1 lg:flex-col lg:gap-0.5">
        {SETTINGS_TABS.map((tab) => {
          const Icon = ICON[tab.id];
          const on = tab.id === active;
          return (
            <li key={tab.id} className="shrink-0">
              <Link
                href={tab.href}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent",
                  on ? "bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line)]" : "text-muted hover:bg-raised/60 hover:text-fg",
                )}
              >
                <Icon aria-hidden className={cn("size-4 shrink-0", on ? "text-accent-text" : "text-faint")} />
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
