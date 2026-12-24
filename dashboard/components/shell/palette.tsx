"use client";

import { Command } from "cmdk";
import { ArrowRightIcon, BellIcon, CornerDownLeftIcon, KeyboardIcon, LogOutIcon, MonitorIcon, MoonIcon, SearchIcon, SunIcon, ZapIcon, type LucideIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Dialog as DialogPrimitive } from "radix-ui";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { logout } from "@/app/actions";
import { useFleetStream } from "@/components/kit/live";
import { Kbd } from "@/components/ui/code";
import { Dialog, DialogBody, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { ICONS } from "@/components/ui/icons";
import { OPEN_NOTIFICATIONS_EVENT } from "@/lib/inbox-core";
import {
  RECENT_KEY,
  addRecent,
  buildRegistry,
  contextOf,
  emptyIndex,
  groupRanked,
  initialGroups,
  parseRecent,
  rank,
  type PaletteCommand,
  type PaletteEntry,
  type PaletteGroup,
  type PaletteIndex,
} from "@/lib/palette-core";
import { SHORTCUT_SHEET, createShortcuts } from "@/lib/shortcuts-core";

interface PaletteApi {
  open: () => void;
  openShortcuts: () => void;
}

const Ctx = createContext<PaletteApi | null>(null);

export function usePalette(): PaletteApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("usePalette must be used inside <PaletteProvider>");
  return ctx;
}

const GROUP_ICONS: Record<PaletteGroup, LucideIcon> = {
  Recent: ICONS.history,
  Actions: ZapIcon,
  "Go to": ArrowRightIcon,
  Projects: ICONS.project,
  Services: ICONS.service,
  Environments: ICONS.environment,
  Servers: ICONS.server,
  Connections: ICONS.connection,
  Domains: ICONS.domain,
  Deployments: ICONS.deployment,
  Preferences: SunIcon,
};

const COMMAND_ICONS: Record<PaletteCommand, LucideIcon> = {
  "theme-light": SunIcon,
  "theme-dark": MoonIcon,
  "theme-system": MonitorIcon,
  "sign-out": LogOutIcon,
  shortcuts: KeyboardIcon,
  notifications: BellIcon,
};

/**
 * ⌘K: jump to anything on any server, open an action's dialog on its page (the palette itself never changes anything), or
 * run a preference. Also the dashboard's keyboard shortcuts (g then a letter, ?).
 */
export function PaletteProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const { setTheme } = useTheme();
  const [isOpen, setOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState<PaletteIndex>(emptyIndex);
  const [loading, setLoading] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const openRef = useRef(false);
  const fetched = useRef({ fresh: false, loading: false });
  const [shortcuts] = useState(() => createShortcuts());
  useFleetStream(() => {
    fetched.current.fresh = false;
  });

  const refresh = useCallback(() => {
    if (fetched.current.loading || fetched.current.fresh) return;
    fetched.current.loading = true;
    setLoading(true);
    fetch("/api/fleet/search", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<PaletteIndex>) : null))
      .then((value) => {
        if (value === null) return;
        setIndex(value);
        fetched.current.fresh = true;
      })
      .catch(() => undefined)
      .finally(() => {
        fetched.current.loading = false;
        setLoading(false);
      });
  }, []);

  const setPalette = useCallback(
    (next: boolean) => {
      openRef.current = next;
      setOpen(next);
      if (next) {
        setQuery("");
        setRecent(parseRecent(window.localStorage.getItem(RECENT_KEY)));
        refresh();
      }
    },
    [refresh],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setPalette(!openRef.current);
        return;
      }
      const blocked = openRef.current || document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
      const result = shortcuts.handle({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, repeat: e.repeat, target: e.target instanceof HTMLElement ? e.target : null }, blocked);
      if (result?.type === "go") {
        e.preventDefault();
        router.push(result.href);
      } else if (result?.type === "help") {
        e.preventDefault();
        setSheetOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setPalette, router, shortcuts]);

  const context = useMemo(() => contextOf(pathname, search), [pathname, search]);
  const registry = useMemo(() => buildRegistry(index), [index]);
  const groups = useMemo(() => (query.trim() === "" ? initialGroups(registry, context, recent) : groupRanked(rank(registry, query, { context, recent }))), [registry, context, recent, query]);

  const choose = useCallback(
    (entry: PaletteEntry) => {
      setPalette(false);
      const next = addRecent(recent, { id: entry.id, group: entry.origin ?? entry.group });
      if (next !== recent) window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      if (entry.href !== undefined) {
        router.push(entry.href);
        return;
      }
      switch (entry.command) {
        case "theme-light":
          setTheme("light");
          break;
        case "theme-dark":
          setTheme("dark");
          break;
        case "theme-system":
          setTheme("system");
          break;
        case "sign-out":
          void logout();
          break;
        case "shortcuts":
          setSheetOpen(true);
          break;
        case "notifications":
          window.dispatchEvent(new Event(OPEN_NOTIFICATIONS_EVENT));
          break;
      }
    },
    [recent, router, setPalette, setTheme],
  );

  const api = useMemo(() => ({ open: () => setPalette(true), openShortcuts: () => setSheetOpen(true) }), [setPalette]);

  return (
    <Ctx.Provider value={api}>
      {children}
      <DialogPrimitive.Root open={isOpen} onOpenChange={setPalette}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/25 dark:bg-black/40 data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out" />
          <DialogPrimitive.Content className="fixed top-[14vh] left-1/2 z-50 w-[calc(100%-2rem)] max-w-[640px] -translate-x-1/2 overflow-hidden rounded-2xl bg-overlay shadow-pop outline-none glass data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out">
            <DialogPrimitive.Title className="sr-only">Search</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">Jump to a project, service, environment, server, connection or domain, or start an action.</DialogPrimitive.Description>
            <Command shouldFilter={false} loop label="Search" className="flex max-h-[min(560px,70vh)] flex-col">
              <div className="flex items-center gap-3 border-b px-4">
                <SearchIcon className="size-[18px] shrink-0 text-faint" aria-hidden />
                <Command.Input
                  value={query}
                  onValueChange={setQuery}
                  placeholder="Search or run an action: deploy, roll back, promote…"
                  className="h-14 min-w-0 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-faint"
                />
                <Kbd>esc</Kbd>
              </div>
              <Command.List className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-faint">
                <Command.Empty className="px-3 py-10 text-center text-[13px] text-muted">{loading ? "Searching…" : "Nothing matches."}</Command.Empty>
                {groups.map(({ group, entries }) => (
                  <Command.Group key={group} heading={group}>
                    {entries.map((entry) => {
                      const Icon = entry.command ? COMMAND_ICONS[entry.command] : GROUP_ICONS[entry.origin ?? entry.group];
                      return (
                        <Command.Item
                          key={`${group}:${entry.id}`}
                          value={`${group}:${entry.id}`}
                          onSelect={() => choose(entry)}
                          className="group flex h-10 cursor-default items-center gap-3 rounded-lg px-3 text-[13px] text-fg outline-none select-none data-[selected=true]:bg-accent data-[selected=true]:text-on-accent"
                        >
                          <Icon className="size-4 shrink-0 text-faint group-data-[selected=true]:text-on-accent" aria-hidden />
                          <span className="truncate">{entry.label}</span>
                          {entry.hint !== undefined && <span className="ml-auto truncate pl-3 text-xs text-faint group-data-[selected=true]:text-on-accent">{entry.hint}</span>}
                          {entry.shortcut !== undefined && (
                            <span className={`${entry.hint === undefined ? "ml-auto" : "ml-2"} flex shrink-0 gap-1 group-data-[selected=true]:hidden`}>
                              {entry.shortcut.map((k, i) => (
                                <Kbd key={`${i}-${k}`}>{k}</Kbd>
                              ))}
                            </span>
                          )}
                          <CornerDownLeftIcon className="hidden size-3.5 shrink-0 group-data-[selected=true]:block" aria-hidden />
                        </Command.Item>
                      );
                    })}
                  </Command.Group>
                ))}
              </Command.List>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t px-4 py-2.5 text-xs text-faint" data-testid="palette-footer">
                <span className="flex items-center gap-3">
                  <span className="flex items-center gap-1">
                    <Kbd>↑</Kbd>
                    <Kbd>↓</Kbd> move
                  </span>
                  <span className="flex items-center gap-1">
                    <Kbd>↵</Kbd> open
                  </span>
                  <span className="flex items-center gap-1">
                    <Kbd>g</Kbd> then a letter to go
                  </span>
                  <span className="flex items-center gap-1">
                    <Kbd>?</Kbd> shortcuts
                  </span>
                </span>
                {index.truncated && <span>A large fleet: only the first of each kind is listed. Type more to narrow.</span>}
              </div>
            </Command>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
        <DialogContent size="md">
          <DialogHeader title="Keyboard shortcuts" description="They work anywhere except while you type in a field." />
          <DialogBody className="grid gap-5">
            {SHORTCUT_SHEET.map((section) => (
              <section key={section.title} aria-label={section.title}>
                <h3 className="mb-2 text-xs font-medium text-faint">{section.title}</h3>
                <ul className="divide-y rounded-xl bg-raised/50 shadow-[inset_0_0_0_1px_var(--line)]">
                  {section.items.map((item) => (
                    <li key={item.keys.join(" ")} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                      <span>{item.label}</span>
                      <span className="flex items-center gap-1">
                        {item.keys.map((k, i) => (
                          <Kbd key={`${i}-${k}`}>{k}</Kbd>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </Ctx.Provider>
  );
}
