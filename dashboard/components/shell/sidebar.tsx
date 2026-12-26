"use client";

import { ArrowLeftIcon, ChevronsUpDownIcon, PlusIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Fragment, type ReactNode } from "react";
import { useAccess } from "@/components/kit/access";
import { useFleetHealth, type FleetHealth } from "@/components/kit/live";
import { SETTINGS_ICONS } from "@/components/settings/icons";
import { AccountMenu } from "@/components/shell/account";
import { LiveIndicator } from "@/components/shell/live-indicator";
import { StatusLine } from "@/components/shell/status-line";
import { Notifications } from "@/components/shell/notifications";
import { usePalette } from "@/components/shell/palette";
import { useScopeState, type TabBadges } from "@/components/shell/scope";
import { UnlockButton } from "@/components/shell/unlock";
import { AppTile } from "@/components/ui/app-tile";
import { StatusDot } from "@/components/ui/badge";
import { KeelsonMark } from "@/components/ui/brand";
import { Kbd } from "@/components/ui/code";
import { ICONS } from "@/components/ui/icons";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Tooltip } from "@/components/ui/overlay";
import { TabLinks, type TabLink } from "@/components/ui/tabs";
import { reachable } from "@/lib/access-core";
import { FLEET_TABS, activeFleetTab, activeProjectTab, activeServerTab, projectHref, projectTabs, scopeOf, serverHref, serverTabs, sidebarItems, type ProjectTabId, type Scope, type ServerTabId } from "@/lib/nav-core";
import { SETTINGS_TABS, activeSettingsTab } from "@/lib/settings-nav-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

export interface SidebarProps {
  servers: { id: string; name: string }[];
  version: string;
  update: { tag: string } | null;
  authenticator: boolean;
  stepUp: boolean;
}

const FLEET_ICONS: Record<string, (typeof ICONS)[keyof typeof ICONS]> = {
  "/": ICONS.overview,
  "/projects": ICONS.project,
  "/servers": ICONS.server,
  "/environments": ICONS.environment,
  "/activity": ICONS.activity,
  "/delivery": ICONS.delivery,
  "/settings": ICONS.settings,
};

const PROJECT_ICONS: Record<ProjectTabId, (typeof ICONS)[keyof typeof ICONS]> = {
  services: ICONS.services,
  environments: ICONS.environment,
  activity: ICONS.activity,
  routes: ICONS.route,
  resources: ICONS.database,
  connections: ICONS.connection,
  config: ICONS.config,
};

const SERVER_ICONS: Record<ServerTabId, (typeof ICONS)[keyof typeof ICONS]> = {
  overview: ICONS.overview,
  containers: ICONS.container,
  jobs: ICONS.job,
  databases: ICONS.database,
  images: ICONS.project,
  traffic: ICONS.activity,
  proxy: ICONS.proxy,
  system: ICONS.cpu,
  observed: ICONS.service,
  config: ICONS.config,
  settings: ICONS.settings,
};

/** The pages of the fleet that are not a list of things the sidebar already shows. */
const PAGES = FLEET_TABS.filter((t) => !["/projects", "/servers", "/settings"].includes(t.href));

type Page = TabLink & { group?: string };
type Entry = { key: string; label: string; href: string; tone: Tone; hint: string };

const ROW = "relative flex h-7 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset";
const rowTone = (on: boolean) => (on ? "bg-raised-strong font-medium text-fg shadow-[inset_2px_0_0_var(--fg)]" : "text-muted hover:bg-raised hover:text-fg");

/**
 * The navigation, a column at the left of every page. It follows where you are: the pages of the fleet with its projects and
 * servers, or, inside a project, a server or the settings, the pages of that one thing, with the way back and a switch to
 * another. On a narrow screen it is a bar at the top with the pages of what is open, and a bar at the bottom.
 */
export function Sidebar({ servers, version, update, authenticator, stepUp }: SidebarProps) {
  const pathname = usePathname();
  const { owner, badges } = useScopeState();
  const health = useFleetHealth();
  const palette = usePalette();
  // A project several servers hold shows one server's copy (`?server=`): the choice follows from page to page.
  const server = useSearchParams().get("server");
  const scope = scopeOf(pathname, owner);
  const fleet = activeFleetTab(pathname);
  const inSettings = fleet === "/settings";
  const access = useAccess();
  const may = (href: string) => reachable(access, href);
  const settingsHref = may("/settings") ? "/settings" : "/settings/security";
  const pages = (inSettings ? settingsLinks(pathname) : scopePages(scope, pathname, health, badges, server)).filter((p) => may(p.href));

  const machines: Entry[] = servers.map((s) => ({ key: s.id, label: s.name, tone: health.servers[s.id]?.tone ?? "muted", hint: health.servers[s.id]?.label ?? "Status unknown", href: serverHref(s.id) }));
  const projects: Entry[] = health.projects.map((p) => ({ key: p.name, label: p.name, tone: p.tone, hint: p.label, href: projectHref(p.name) }));
  const here = inSettings ? "Settings" : scope.kind === "project" ? scope.project : scope.kind === "server" ? (machines.find((m) => m.key === scope.server)?.label ?? scope.server) : "Keelson";

  return (
    <>
      <aside
        aria-label="Navigation"
        className={cn(
          "z-40 flex bg-chassis",
          "sticky top-0 flex-wrap items-center gap-x-2 px-4 pt-2 max-lg:shadow-[0_1px_0_var(--line)]",
          pages.length === 0 && "max-lg:pb-2",
          "lg:fixed lg:top-0 lg:bottom-7 lg:left-0 lg:w-56 lg:flex-col lg:flex-nowrap lg:items-stretch lg:gap-0 lg:border-r lg:p-2.5",
        )}
      >
        <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 lg:flex-none lg:pl-2">
          <Link href="/" aria-label="Keelson, console" className="flex min-w-0 items-center gap-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent">
            <KeelsonMark className="size-4.5" />
            <span className="truncate text-sm font-semibold text-fg">
              <span className="lg:hidden">{here}</span>
              <span className="max-lg:hidden">Keelson</span>
            </span>
          </Link>
          <div className="lg:hidden">
            <LiveIndicator />
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <button type="button" onClick={palette.open} aria-label="Search" className="flex size-8 items-center justify-center rounded-md text-muted outline-none hover:bg-raised hover:text-fg focus-visible:ring-2 focus-visible:ring-accent lg:hidden">
              <SearchIcon className="size-4" aria-hidden />
            </button>
            {stepUp && <UnlockButton authenticator={authenticator} />}
            <Notifications />
          </div>
          <div className="lg:hidden">
            <AccountMenu version={version} update={update} openShortcuts={palette.openShortcuts} compact />
          </div>
        </div>

        {pages.length > 0 && <TabLinks tabs={pages} label={`Pages of ${here}`} className="mt-1 w-full lg:hidden" />}

        <button
          type="button"
          onClick={palette.open}
          className="mt-3 hidden h-8.5 shrink-0 items-center gap-2 rounded-md bg-surface px-2 text-[13px] text-faint shadow-[inset_0_0_0_1px_var(--line)] transition-shadow outline-none hover:shadow-[inset_0_0_0_1px_var(--line-strong)] focus-visible:ring-2 focus-visible:ring-accent lg:flex"
        >
          <SearchIcon className="size-3.5" aria-hidden />
          <span>Go to or do</span>
          <Kbd className="ml-auto">⌘K</Kbd>
        </button>

        <nav aria-label="Main" className="no-scrollbar -mx-1 mt-3 hidden min-h-0 flex-1 overflow-y-auto px-1 pb-2 lg:block">
          {pages.length === 0 ? (
            <div className="space-y-5">
              <ul className="space-y-px">
                {PAGES.filter((t) => may(t.href)).map((t) => (
                  <li key={t.href}>
                    <PageLink href={t.href} label={t.label} icon={FLEET_ICONS[t.href]} on={fleet === t.href} />
                  </li>
                ))}
              </ul>
              <Group title="Projects" href="/projects" on={pathname === "/projects"} add={may("/projects/new") ? { href: "/projects/new", label: "New project" } : undefined} items={projects} loading={!health.loaded} empty={health.loaded && projects.length === 0} />
              {may("/servers") && (
                <Group title="Servers" href="/servers" on={pathname === "/servers"} add={may("/servers/new") ? { href: "/servers/new", label: "Add server" } : undefined} items={machines} empty={machines.length === 0} />
              )}
            </div>
          ) : (
            <>
              <Link href={may("/") ? "/" : "/projects"} className={cn(ROW, "text-muted hover:bg-raised hover:text-fg")}>
                <ArrowLeftIcon className="size-4 shrink-0 text-faint" aria-hidden />
                {may("/") ? "Console" : "Projects"}
              </Link>
              <div className="mt-2 mb-3">
                {scope.kind === "project" && !inSettings ? (
                  <Switcher name={here} icon={<AppTile name={here} size="xs" />} items={projects} current={scope.project} all={{ href: "/projects", label: "All projects" }} add={may("/projects/new") ? { href: "/projects/new", label: "New project" } : undefined} />
                ) : scope.kind === "server" && !inSettings ? (
                  <Switcher name={here} icon={<ICONS.server className="size-4 text-muted" aria-hidden />} items={machines} current={scope.server} all={{ href: "/servers", label: "All servers" }} add={may("/servers/new") ? { href: "/servers/new", label: "Add server" } : undefined} />
                ) : (
                  <Link href={settingsHref} className={cn(ROW, "font-medium text-fg hover:bg-raised")}>
                    Settings
                  </Link>
                )}
              </div>
              <ScopePages pages={pages} label={`Pages of ${here}`} />
            </>
          )}
        </nav>

        <div className="mt-auto hidden shrink-0 space-y-px border-t pt-2 lg:block">
          {!inSettings && <PageLink href={settingsHref} label="Settings" icon={ICONS.settings} on={false} />}
          <AccountMenu version={version} update={update} openShortcuts={palette.openShortcuts} />
        </div>
      </aside>
      <StatusLine health={health} openPalette={palette.open} openShortcuts={palette.openShortcuts} />
      <BottomBar active={scope.kind === "project" ? "/projects" : scope.kind === "server" ? "/servers" : fleet} />
    </>
  );
}

function PageLink({ href, label, icon: Icon, on }: { href: string; label: string; icon: (typeof ICONS)[keyof typeof ICONS]; on: boolean }) {
  return (
    <Link href={href} aria-current={on ? "page" : undefined} className={cn(ROW, rowTone(on))}>
      <Icon className={cn("size-4 shrink-0", !on && "text-faint")} aria-hidden />
      <span className="truncate">{label}</span>
    </Link>
  );
}

/** A state in a list of the navigation: only what is not fine has a colour; the word is always there for who does not see it. */
function Dot({ tone, hint }: { tone: Tone; hint: string }) {
  return tone === "success" ? <span className="sr-only">{hint}</span> : <StatusDot tone={tone} label={hint} className="size-1.5" />;
}

/** A list of things (the projects, the servers) under its name, which opens the page of all of them. */
function Group({ title, href, on, add, items, loading = false, empty }: { title: string; href: string; on: boolean; add?: { href: string; label: string }; items: readonly Entry[]; loading?: boolean; empty: boolean }) {
  const { shown, hidden } = sidebarItems(items, null);
  return (
    <section aria-label={title} className="group/group">
      <div className="relative mb-0.5">
        <Link href={href} aria-current={on ? "page" : undefined} className={cn("flex h-7 items-center rounded-md px-2 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset", on ? "bg-raised-strong text-fg" : "text-faint hover:text-fg")}>
          {title}
        </Link>
        {add && (
          <Tooltip content={add.label} side="right">
            <Link href={add.href} aria-label={add.label} className="absolute top-0 right-0 flex size-7 items-center justify-center rounded-md text-faint transition-colors outline-none hover:bg-raised hover:text-fg focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset">
              <PlusIcon className="size-3.5" aria-hidden />
            </Link>
          </Tooltip>
        )}
      </div>
      <ul className="space-y-px">
        {loading && shown.length === 0 && [0, 1, 2].map((i) => <li key={i} aria-hidden className="skeleton mx-2 my-2.5 h-3" />)}
        {shown.map((m) => (
          <li key={m.key}>
            <Link href={m.href} className={cn(ROW, rowTone(false))}>
              <span className="min-w-0 flex-1 truncate">{m.label}</span>
              <Dot tone={m.tone} hint={m.hint} />
            </Link>
          </li>
        ))}
        {empty && add && (
          <li>
            <Link href={add.href} className={cn(ROW, "text-accent-text hover:bg-raised")}>
              {add.label}
            </Link>
          </li>
        )}
        {hidden > 0 && (
          <li>
            <Link href={href} className={cn(ROW, "text-faint hover:bg-raised hover:text-fg")}>
              {hidden} more
            </Link>
          </li>
        )}
      </ul>
    </section>
  );
}

/** What is open, and the way to another one of the same kind. */
function Switcher({ name, icon, items, current, all, add }: { name: string; icon: ReactNode; items: readonly Entry[]; current: string; all: { href: string; label: string }; add?: { href: string; label: string } }) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" aria-label={`${name}, switch`} className={cn(ROW, "h-8 bg-surface font-medium text-fg shadow-[inset_0_0_0_1px_var(--line)] hover:shadow-[inset_0_0_0_1px_var(--line-strong)]")}>
          <span className="flex size-4.5 shrink-0 items-center justify-center">{icon}</span>
          <span className="min-w-0 flex-1 truncate text-left">{name}</span>
          <ChevronsUpDownIcon className="size-3.5 shrink-0 text-faint" aria-hidden />
        </button>
      </MenuTrigger>
      <MenuContent align="start" className="w-60">
        {items.map((m) => (
          <MenuItem key={m.key} asChild>
            <Link href={m.href} aria-current={m.key === current ? "true" : undefined} className={cn(m.key === current && "font-medium")}>
              <StatusDot tone={m.tone} label={m.hint} className="size-1.5" />
              <span className="truncate">{m.label}</span>
            </Link>
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem asChild>
          <Link href={all.href}>{all.label}</Link>
        </MenuItem>
        {add && (
          <MenuItem asChild>
            <Link href={add.href}>{add.label}</Link>
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}

/** The pages of what is open, under their headings. */
function ScopePages({ pages, label }: { pages: readonly Page[]; label: string }) {
  return (
    <ul aria-label={label} className="space-y-px">
      {pages.map((t, i) => (
        <Fragment key={t.href}>
          {t.group && t.group !== pages[i - 1]?.group && <li className="px-2 pt-4 pb-1 text-xs font-medium text-faint">{t.group}</li>}
          <li>
            <Link href={t.href} aria-current={t.active ? "page" : undefined} className={cn(ROW, rowTone(t.active ?? false))}>
              {t.icon && <span className={cn("shrink-0 [&_svg]:size-4", !t.active && "text-faint")}>{t.icon}</span>}
              <span className="min-w-0 flex-1 truncate">{t.label}</span>
              {t.attention && <span role="img" aria-label="Needs a look" className={cn("size-1.5 rounded-full", t.attention === "danger" ? "bg-danger" : "bg-warning")} />}
              {t.count !== undefined && <span className={cn("tabular text-xs font-normal", t.active ? "text-muted" : "text-faint")}>{t.count}</span>}
            </Link>
          </li>
        </Fragment>
      ))}
    </ul>
  );
}

/** The pages of the fleet on a narrow screen. */
function BottomBar({ active }: { active: string | null }) {
  const access = useAccess();
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-40 flex border-t bg-chassis pb-[env(safe-area-inset-bottom)] lg:hidden">
      {FLEET_TABS.filter((t) => reachable(access, t.href)).map((t) => {
        const Icon = FLEET_ICONS[t.href];
        const on = t.href === active;
        return (
          <Link key={t.href} href={t.href} aria-label={t.label} aria-current={on ? "page" : undefined} className={cn("flex h-13 flex-1 items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset", on ? "text-fg shadow-[inset_0_2px_0_var(--fg)]" : "text-faint active:bg-raised")}>
            <Icon className="size-5" aria-hidden />
          </Link>
        );
      })}
    </nav>
  );
}

function settingsLinks(pathname: string): TabLink[] {
  const active = activeSettingsTab(pathname);
  return SETTINGS_TABS.map((t) => {
    const Icon = SETTINGS_ICONS[t.id];
    return { href: t.href, label: t.label, icon: <Icon aria-hidden />, active: t.id === active };
  });
}

function scopePages(scope: Scope, pathname: string, health: FleetHealth, badges: TabBadges | null, server: string | null): Page[] {
  if (scope.kind === "project") {
    const query = server ? `?server=${encodeURIComponent(server)}` : "";
    // Any page of the project that is not a tab (a service, a deployment) belongs to Services.
    const current = activeProjectTab(pathname, scope.project);
    return projectTabs(scope.project, badges?.counts ?? {}).map((t) => {
      const Icon = PROJECT_ICONS[t.id];
      return { href: `${t.href}${query}`, label: t.label, icon: <Icon aria-hidden />, count: t.count, attention: badges?.attention[t.id], active: t.id === current, group: t.group };
    });
  }
  if (scope.kind === "server") {
    const machine = health.servers[scope.server]?.machine ?? false;
    // The agent's update and uninstall pages are reached from Settings: they light it.
    const current = /\/(update|uninstall)$/.test(pathname) ? "settings" : activeServerTab(pathname, scope.server);
    return serverTabs(scope.server, machine).map((t) => {
      const Icon = SERVER_ICONS[t.id];
      return { href: t.href, label: t.label, icon: <Icon aria-hidden />, active: t.id === current, group: t.group };
    });
  }
  return [];
}
