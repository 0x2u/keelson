"use client";

import { ArrowUpCircleIcon, BookOpenIcon, ChevronsUpDownIcon, KeyboardIcon, LogOutIcon, MonitorIcon, MoonIcon, PaletteIcon, Settings2Icon, SunIcon } from "lucide-react";
import { useTheme } from "next-themes";
import Link from "next/link";
import { logout } from "@/app/actions";
import { useAccess } from "@/components/kit/access";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/overlay";
import { reachable } from "@/lib/access-core";
import { ROLE_LABELS } from "@/lib/accounts-core";
import { cn } from "@/lib/utils";

/** Two letters for the avatar: of the first two words, or of the one. */
const initials = (name: string): string => {
  const [a = "", b = ""] = name.trim().split(/\s+/);
  return (b ? a.slice(0, 1) + b.slice(0, 1) : a.slice(0, 2)).toUpperCase();
};

/** The documentation of the repository, in a new tab. */
const DOCS_URL = "https://github.com/0x2u/keelson/tree/main/docs";

const AVATAR = "flex shrink-0 items-center justify-center rounded-full bg-raised-strong font-medium text-fg";

/** Who is signed in: the theme, the settings, the version and its update, and the way out. `compact` is the avatar alone. */
export function AccountMenu({ version, update, openShortcuts, compact = false }: { version: string; update: { tag: string } | null; openShortcuts: () => void; compact?: boolean }) {
  const { theme, setTheme } = useTheme();
  const access = useAccess();
  const badge = initials(access.name);
  return (
    <Menu>
      <MenuTrigger asChild>
        {compact ? (
          <button type="button" aria-label="Account" className="relative ml-1 flex size-8 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent">
            <span className={cn(AVATAR, "size-7 text-[11px]")}>{badge}</span>
            {update && <span role="img" aria-label="Update available" className="absolute top-0 right-0 size-2.5 rounded-full bg-accent" />}
          </button>
        ) : (
          <button type="button" className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset aria-expanded:bg-raised">
            <span className={cn(AVATAR, "size-6 text-[10px]")}>{badge}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] leading-4 font-medium text-fg">{access.name}</span>
              <span className={cn("block truncate text-[11px] leading-4", update ? "font-medium text-accent-text" : "text-faint")}>{update ? `Update to ${update.tag}` : `Keelson ${version}`}</span>
            </span>
            <ChevronsUpDownIcon className="size-3.5 shrink-0 text-faint" aria-hidden />
          </button>
        )}
      </MenuTrigger>
      <MenuContent className="w-60">
        <div className="flex items-center gap-3 px-2.5 py-2">
          <span className={cn(AVATAR, "size-8 text-xs")}>{badge}</span>
          <div className="min-w-0">
            <p className="text-[13px] font-medium">{access.name}</p>
            <p className="truncate font-mono text-[11px] text-faint">{ROLE_LABELS[access.role]} · Keelson {version}</p>
          </div>
        </div>
        {update && (
          <MenuItem asChild>
            <Link href="/settings" className="text-accent-text">
              <ArrowUpCircleIcon className="text-accent-text!" /> Update available: {update.tag}
            </Link>
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuLabel>Theme</MenuLabel>
        <MenuRadioGroup value={theme ?? "system"} onValueChange={setTheme}>
          <MenuRadioItem value="light">
            <SunIcon /> Light
          </MenuRadioItem>
          <MenuRadioItem value="dark">
            <MoonIcon /> Dark
          </MenuRadioItem>
          <MenuRadioItem value="system">
            <MonitorIcon /> System
          </MenuRadioItem>
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem asChild>
          <Link href={reachable(access, "/settings") ? "/settings" : "/settings/security"}>
            <Settings2Icon /> Settings
          </Link>
        </MenuItem>
        <MenuItem asChild>
          <Link href="/settings/appearance">
            <PaletteIcon /> Appearance
          </Link>
        </MenuItem>
        <MenuItem onSelect={openShortcuts}>
          <KeyboardIcon /> Keyboard shortcuts
        </MenuItem>
        <MenuItem asChild>
          <a href={DOCS_URL} target="_blank" rel="noreferrer">
            <BookOpenIcon /> Documentation
          </a>
        </MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={() => void logout()}>
          <LogOutIcon /> Sign out
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
