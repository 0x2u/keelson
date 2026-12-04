"use client";

import { Command } from "cmdk";
import { ArrowUpCircleIcon, BookOpenIcon, CheckIcon, ChevronsUpDownIcon, KeyboardIcon, LogOutIcon, MonitorIcon, MoonIcon, PlusIcon, SearchIcon, Settings2Icon, SunIcon } from "lucide-react";
import { useTheme } from "next-themes";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { logout } from "@/app/actions";
import { useFleetConnection, useFleetHealth, type FleetHealth } from "@/components/kit/live";
import { Notifications } from "@/components/shell/notifications";
import { usePalette } from "@/components/shell/palette";
import { useScopeState, type TabBadges } from "@/components/shell/scope";
import { UnlockButton } from "@/components/shell/unlock";
import { StatusDot } from "@/components/ui/badge";
import { KeelsonTile } from "@/components/ui/brand";
import { Kbd } from "@/components/ui/code";
import { ICONS } from "@/components/ui/icons";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger, Popover, PopoverContent, PopoverTrigger, Tooltip } from "@/components/ui/overlay";
import { TabLinks, type TabLink } from "@/components/ui/tabs";
import { liveIndicator } from "@/lib/inbox-core";
import { FLEET_TABS, activeFleetTab, activeProjectTab, activeServerTab, projectTabs, scopeOf, serverTabs, type Scope } from "@/lib/nav-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

/** The documentation of the repository, in a new tab. */
const DOCS_URL = "https://github.com/0x2u/keelson/tree/main/docs";

export interface HeaderProps {
  servers: { id: string; name: string }[];
  version: string;
  update: { tag: string } | null;
  authenticator: boolean;
  stepUp: boolean;
}

/**
 * The header of every page: the mark (home), where you are (the fleet, or a project or a server with a switcher), search,
 * the live indicator, the padlock, the notifications and the account; then the tabs of that place.
 */
export function Header({ servers, version, update, authenticator, stepUp }: HeaderProps) {
  const pathname = usePathname();
  const { owner, badges } = useScopeState();
  const health = useFleetHealth();
  const scope = scopeOf(pathname, owner);
  const palette = usePalette();
  // A project several servers hold shows one server's copy (`?server=`): the choice follows from tab to tab.
  const server = useSearchParams().get("server");
  const tabs = scopeTabs(scope, pathname, health, badges, server);

  return (
    <header className="sticky top-0 z-40 border-b bg-canvas">
      <div className="mx-auto flex h-14 max-w-[1320px] items-center gap-2 px-4 md:px-8">
        <Link href="/" aria-label="Keelson, overview" className="flex items-center gap-2.5 rounded-lg pr-1 outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <KeelsonTile />
          <span className={cn("text-[15px] font-semibold text-fg", scope.kind !== "fleet" && "hidden sm:inline")}>Keelson</span>
        </Link>
        {scope.kind !== "fleet" && (
          <>
            <Slash />
            <ScopeSwitcher scope={scope} servers={servers} health={health} />
          </>
        )}
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={palette.open}
            className="mr-1 hidden h-8 w-56 items-center gap-2 rounded-lg bg-sunken px-2.5 text-[13px] text-faint shadow-[inset_0_0_0_1px_var(--line-strong)] transition-colors outline-none hover:text-muted focus-visible:ring-2 focus-visible:ring-accent md:flex lg:w-72"
          >
            <SearchIcon className="size-4" aria-hidden />
            <span>Search or jump to…</span>
            <span className="ml-auto flex gap-0.5">
              <Kbd>⌘</Kbd>
              <Kbd>K</Kbd>
            </span>
          </button>
          <button type="button" onClick={palette.open} aria-label="Search" className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg md:hidden">
            <SearchIcon className="size-[17px]" aria-hidden />
          </button>
          <LiveIndicator />
          {stepUp && <UnlockButton authenticator={authenticator} />}
          <Notifications />
          <AccountMenu version={version} update={update} openShortcuts={palette.openShortcuts} />
        </div>
      </div>
      <div className="mx-auto max-w-[1320px] px-4 md:px-8">
        <TabLinks tabs={tabs} label={scope.kind === "fleet" ? "Main" : scope.kind === "project" ? "Project" : "Server"} />
      </div>
    </header>
  );
}

function Slash() {
  return (
    <svg viewBox="0 0 16 24" aria-hidden className="h-6 w-4 shrink-0 text-line-strong">
      <path d="M11 4 5 20" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function scopeTabs(scope: Scope, pathname: string, health: FleetHealth, badges: TabBadges | null, server: string | null): TabLink[] {
  if (scope.kind === "project") {
    const query = server ? `?server=${encodeURIComponent(server)}` : "";
    // Any page of the project that is not a tab (a service, a deployment) belongs to Services.
    const current = activeProjectTab(pathname, scope.project);
    return projectTabs(scope.project, badges?.counts ?? {}).map((t) => ({ href: `${t.href}${query}`, label: t.label, count: t.count, attention: badges?.attention[t.id], active: t.id === current }));
  }
  if (scope.kind === "server") {
    const machine = health.servers[scope.server]?.machine ?? false;
    // The agent's update and uninstall pages are reached from Settings: they light it.
    const current = /\/(update|uninstall)$/.test(pathname) ? "settings" : activeServerTab(pathname, scope.server);
    return serverTabs(scope.server, machine).map((t) => ({ href: t.href, label: t.label, active: t.id === current }));
  }
  const active = activeFleetTab(pathname);
  return FLEET_TABS.map((t) => ({ href: t.href, label: t.label, active: t.href === active }));
}

const LIVE_DOT = { live: "success", quiet: "muted", stale: "warning" } as const satisfies Record<string, Tone>;

/** Whether the pages follow the servers: a dot, the word on wide screens, the detail on hover. */
function LiveIndicator() {
  const connection = useFleetConnection();
  const [history, setHistory] = useState({ seen: connection, wasLive: connection === "live", since: null as number | null });
  if (history.seen !== connection) {
    // eslint-disable-next-line react-hooks/purity -- the moment the connection changed
    const at = Date.now();
    setHistory({ seen: connection, wasLive: history.wasLive || connection === "live", since: connection === "live" ? null : (history.since ?? at) });
  }
  const view = liveIndicator(connection, history.wasLive, history.since);
  return (
    <Tooltip content={view.tooltip} side="bottom">
      <span
        role="status"
        tabIndex={0}
        data-testid="live-indicator"
        data-state={view.tone}
        className={cn(
          "mr-1 flex h-8 items-center gap-2 rounded-lg px-2 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent",
          view.tone === "stale" ? "bg-warning-soft text-warning-text" : "text-muted",
        )}
      >
        <StatusDot tone={LIVE_DOT[view.tone]} live={view.tone === "live"} />
        <span className="hidden lg:inline">{view.label}</span>
        <span className="sr-only lg:hidden">{view.label}</span>
      </span>
    </Tooltip>
  );
}

/** The project or server the page is about, with a list to switch to another. */
function ScopeSwitcher({ scope, servers, health }: { scope: Exclude<Scope, { kind: "fleet" }>; servers: { id: string; name: string }[]; health: FleetHealth }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const isProject = scope.kind === "project";
  const items = isProject
    ? health.projects.map((p) => ({ key: p.name, label: p.name, tone: p.tone, hint: p.label, href: `/projects/${encodeURIComponent(p.name)}` }))
    : servers.map((s) => {
        const h = health.servers[s.id];
        return { key: s.id, label: s.name, tone: h?.tone ?? ("muted" as Tone), hint: h?.label ?? "", href: `/servers/${encodeURIComponent(s.id)}` };
      });
  const currentKey = isProject ? scope.project : scope.server;
  const current = items.find((i) => i.key === currentKey);
  const label = isProject ? scope.project : (servers.find((s) => s.id === scope.server)?.name ?? scope.server);
  const Icon = isProject ? ICONS.project : ICONS.server;
  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="flex min-w-0 items-center">
        <Link href={isProject ? `/projects/${encodeURIComponent(scope.project)}` : `/servers/${encodeURIComponent(scope.server)}`} className="flex min-w-0 items-center gap-2 rounded-l-lg py-1 pr-1 pl-2 text-[14px] font-medium text-fg outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent">
          <Icon className="size-4 shrink-0 text-faint" aria-hidden />
          <span className="truncate">{label}</span>
          {current && <StatusDot tone={current.tone} label={current.hint} />}
        </Link>
        <PopoverTrigger asChild>
          <button type="button" aria-label={isProject ? "Switch project" : "Switch server"} className="flex h-7 w-6 items-center justify-center rounded-r-lg text-faint outline-none hover:bg-raised hover:text-fg focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-raised">
            <ChevronsUpDownIcon className="size-3.5" />
          </button>
        </PopoverTrigger>
      </div>
      <PopoverContent className="w-72 p-0" align="start">
        <Command loop label={isProject ? "Projects" : "Servers"}>
          <Command.Input placeholder={isProject ? "Find a project…" : "Find a server…"} className="h-11 w-full border-b bg-transparent px-4 text-[13px] outline-none placeholder:text-faint" />
          <Command.List className="max-h-72 overflow-y-auto p-1.5">
            <Command.Empty className="px-3 py-6 text-center text-[13px] text-muted">No match.</Command.Empty>
            {items.map((i) => (
              <Command.Item key={i.key} value={`${i.label} ${i.key}`} onSelect={() => go(i.href)} className="flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-[13px] outline-none data-[selected=true]:bg-raised">
                <StatusDot tone={i.tone} label={i.hint} />
                <span className="truncate">{i.label}</span>
                {i.key === currentKey && <CheckIcon className="ml-auto size-4 text-accent-text" />}
              </Command.Item>
            ))}
          </Command.List>
          <div className="grid gap-0.5 border-t p-1.5">
            <Command.Item onSelect={() => go(isProject ? "/projects" : "/servers")} className="flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-[13px] text-muted outline-none data-[selected=true]:bg-raised data-[selected=true]:text-fg">
              <Icon className="size-4" /> {isProject ? "All projects" : "All servers"}
            </Command.Item>
            <Command.Item onSelect={() => go(isProject ? "/projects/new" : "/servers/new")} className="flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-[13px] text-muted outline-none data-[selected=true]:bg-raised data-[selected=true]:text-fg">
              <PlusIcon className="size-4" /> {isProject ? "New project" : "Add server"}
            </Command.Item>
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function AccountMenu({ version, update, openShortcuts }: { version: string; update: { tag: string } | null; openShortcuts: () => void }) {
  const { theme, setTheme } = useTheme();
  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" aria-label="Account" className="relative ml-1 flex size-8 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <span className="flex size-7 items-center justify-center rounded-full bg-raised text-[11px] font-semibold text-muted shadow-[inset_0_0_0_1px_var(--line-strong)]">OP</span>
          {update && <span aria-label="Update available" className="absolute top-0 right-0 size-2.5 rounded-full bg-accent ring-2 ring-canvas" />}
        </button>
      </MenuTrigger>
      <MenuContent className="w-60">
        <div className="flex items-center gap-3 px-2.5 py-2">
          <span className="flex size-8 items-center justify-center rounded-full bg-raised text-xs font-semibold text-muted shadow-[inset_0_0_0_1px_var(--line-strong)]">OP</span>
          <div className="min-w-0">
            <p className="text-[13px] font-medium">Operator</p>
            <p className="truncate font-mono text-[11px] text-faint">Keelson {version}</p>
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
          <Link href="/settings">
            <Settings2Icon /> Settings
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
