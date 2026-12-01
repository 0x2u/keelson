"use client";

import { SearchIcon } from "lucide-react";
import { useCommandPalette } from "@/components/shell/command-palette";
import { LiveIndicator } from "@/components/shell/live-indicator";
import { NotificationsBell } from "@/components/shell/notifications-bell";
import { Separator } from "@/components/ui/separator";
import { UnlockButton } from "@/components/shell/UnlockButton";
import { SidebarTrigger } from "@/components/ui/sidebar";

export function Topbar({ authenticator, stepUp }: { authenticator: boolean; stepUp: boolean }) {
  const palette = useCommandPalette();
  return (
    <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-4">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
      <button
        type="button"
        onClick={palette.open}
        className="flex h-8 w-full max-w-xs items-center gap-2 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <SearchIcon className="size-4" aria-hidden />
        <span className="flex-1 text-left">Search…</span>
        <kbd className="hidden font-mono text-xs text-muted-foreground/80 sm:inline">⌘K</kbd>
      </button>
      <LiveIndicator />
      <NotificationsBell />
      {stepUp && <UnlockButton authenticator={authenticator} />}
    </header>
  );
}
