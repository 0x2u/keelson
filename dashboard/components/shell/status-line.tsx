"use client";

import Link from "next/link";
import type { FleetHealth } from "@/components/kit/live";
import { LiveIndicator } from "@/components/shell/live-indicator";
import { useAccess } from "@/components/kit/access";
import { StatusDot } from "@/components/ui/badge";
import { Kbd } from "@/components/ui/code";
import { RelativeTime } from "@/components/ui/time";
import { reachable } from "@/lib/access-core";
import { cn } from "@/lib/utils";

const ITEM = "flex h-full shrink-0 items-center gap-2 px-3 transition-colors outline-none hover:bg-raised hover:text-fg focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset";

/**
 * The line at the foot of every page: whether the pages follow the servers, how many answer, the alarms, and what is under way,
 * wherever one is. Each opens what it speaks of.
 */
export function StatusLine({ health, openPalette, openShortcuts }: { health: FleetHealth; openPalette: () => void; openShortcuts: () => void }) {
  const access = useAccess();
  const servers = Object.values(health.servers);
  const up = servers.filter((s) => s.reach === "up").length;
  const { critical, warning } = health.alarms;
  const toConsole = reachable(access, "/");
  const [first, ...more] = health.operations;
  const alarms = (
    <>
      <span className={cn("flex items-center gap-1.5 tabular", critical > 0 && "font-medium text-danger-text")}>
        <StatusDot tone={critical > 0 ? "danger" : "muted"} className="size-[7px]" />
        {critical} critical
      </span>
      <span className={cn("flex items-center gap-1.5 tabular", warning > 0 && "font-medium text-warning-text")}>
        <StatusDot tone={warning > 0 ? "warning" : "muted"} className="size-[7px]" />
        {warning} {warning === 1 ? "warning" : "warnings"}
      </span>
    </>
  );
  return (
    <footer aria-label="Status" data-testid="status-line" className="fixed inset-x-0 bottom-0 z-40 hidden h-7 items-center border-t bg-chassis text-xs text-muted lg:flex">
      <span className="flex h-full items-center pl-2">
        <LiveIndicator />
      </span>
      {health.loaded && (
        <>
          {servers.length > 0 && reachable(access, "/servers") && (
            <Link href="/servers" className={cn(ITEM, "tabular")}>
              {up === servers.length ? `${up} server${up === 1 ? "" : "s"} up` : `${up} of ${servers.length} servers up`}
            </Link>
          )}
          {toConsole ? (
            <Link href="/?show=attention" className={ITEM} aria-label={`Alarms: ${critical} critical, ${warning} warnings`}>
              {alarms}
            </Link>
          ) : (
            <span className="flex items-center gap-2 px-3">{alarms}</span>
          )}
          {first ? (
            <Link href={first.href} className={cn(ITEM, "min-w-0 shrink")} data-testid="under-way">
              <StatusDot tone={first.view.tone} live={first.view.live} className="size-[7px]" />
              <span className="truncate text-fg">{first.text}</span>
              <span className="shrink-0">
                on {first.server}, {first.view.label.toLowerCase()}
              </span>
              <RelativeTime at={first.startedAt} className="shrink-0 text-faint" />
              {more.length > 0 && <span className="shrink-0">and {more.length} more</span>}
            </Link>
          ) : (
            <span className="px-3">Nothing under way</span>
          )}
        </>
      )}
      <span className="ml-auto flex h-full items-center">
        <button type="button" onClick={openPalette} className={ITEM}>
          Commands <Kbd className="h-4 text-[10px]">⌘K</Kbd>
        </button>
        <button type="button" onClick={openShortcuts} className={ITEM}>
          Keys <Kbd className="h-4 min-w-4 text-[10px]">?</Kbd>
        </button>
      </span>
    </footer>
  );
}
