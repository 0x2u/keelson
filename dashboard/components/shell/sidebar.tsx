"use client";

import { ChevronDownIcon, PlusIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useFleetHealth, type FleetHealth } from "@/components/kit/live";
import { SETTINGS_ICONS } from "@/components/settings/icons";
import { AccountMenu } from "@/components/shell/account";
import { LiveIndicator } from "@/components/shell/live-indicator";
import { Notifications } from "@/components/shell/notifications";
import { usePalette } from "@/components/shell/palette";
import { useScopeState, type TabBadges } from "@/components/shell/scope";
import { UnlockButton } from "@/components/shell/unlock";
import { AppTile } from "@/components/ui/app-tile";
import { StatusDot } from "@/components/ui/badge";
import { KeelsonTile } from "@/components/ui/brand";
import { Kbd } from "@/components/ui/code";
import { ICONS } from "@/components/ui/icons";
import { Tooltip } from "@/components/ui/overlay";
import { TabLinks, type TabLink } from "@/components/ui/tabs";
import { FLEET_TABS, activeFleetTab, activeProjectTab, activeServerTab, projectHref, projectTabs, scopeOf, serverHref, serverTabs, sidebarItems, type Scope } from "@/lib/nav-core";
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

/** The pages of the fleet that are not a list of things the sidebar already shows. */
const PAGES = FLEET_TABS.filter((t) => !["/projects", "/servers", "/settings"].includes(t.href));

const ROW = "group/row relative flex h-8 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset";
const rowTone = (on: boolean) => (on ? "bg-knob text-fg shadow-knob" : "text-muted hover:bg-raised hover:text-fg");

/**
 * The navigation, one floating panel at the left of every page: search, the pages of the fleet, each server and each project
 * with its state, and the pages of the one that is open under its name. On a narrow screen it is a bar at the top with the
 * pages of what is open, and a dock at the bottom.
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
  const pages = inSettings ? settingsLinks(pathname) : scopePages(scope, pathname, health, badges, server);
  const here = inSettings ? "Settings" : scope.kind === "project" ? scope.project : scope.kind === "server" ? (servers.find((s) => s.id === scope.server)?.name ?? scope.server) : "Keelson";

  const machines = sidebarItems(
    servers.map((s) => ({ key: s.id, label: s.name, tone: health.servers[s.id]?.tone ?? ("muted" as Tone), hint: health.servers[s.id]?.label ?? "Status unknown", href: serverHref(s.id) })),
    scope.kind === "server" ? scope.server : null,
  );
  const projects = sidebarItems(
    health.projects.map((p) => ({ key: p.name, label: p.name, tone: p.tone, hint: p.label, href: projectHref(p.name) })),
    scope.kind === "project" ? scope.project : null,
  );

  return (
    <>
      <aside
        aria-label="Navigation"
        className={cn(
          "glass z-40 flex bg-glass shadow-card",
          "sticky top-0 flex-wrap items-center gap-x-2 px-3 py-2",
          "lg:fixed lg:inset-y-2.5 lg:left-2.5 lg:w-[252px] lg:flex-col lg:flex-nowrap lg:items-stretch lg:gap-0 lg:rounded-xl lg:p-3",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 lg:flex-none lg:px-1">
          <Link href="/" aria-label="Keelson, overview" className="flex min-w-0 items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent">
            <KeelsonTile />
            <span className="truncate text-[15px] font-semibold text-fg">
              <span className="lg:hidden">{here}</span>
              <span className="max-lg:hidden">Keelson</span>
            </span>
          </Link>
          <LiveIndicator />
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <button type="button" onClick={palette.open} aria-label="Search" className="flex size-8 items-center justify-center rounded-md text-muted outline-none hover:bg-raised hover:text-fg focus-visible:ring-2 focus-visible:ring-accent lg:hidden">
              <SearchIcon className="size-[17px]" aria-hidden />
            </button>
            {stepUp && <UnlockButton authenticator={authenticator} />}
            <Notifications />
          </div>
          <div className="lg:hidden">
            <AccountMenu version={version} update={update} openShortcuts={palette.openShortcuts} compact />
          </div>
        </div>

        {pages.length > 0 && <TabLinks tabs={pages} label={`Pages of ${here}`} className="mt-2 w-full lg:hidden" />}

        <button
          type="button"
          onClick={palette.open}
          className="mt-3 hidden h-8 shrink-0 items-center gap-2 rounded-md bg-raised px-2.5 text-[13px] text-faint transition-colors outline-none hover:bg-raised-strong hover:text-muted focus-visible:ring-2 focus-visible:ring-accent lg:flex"
        >
          <SearchIcon className="size-3.5" aria-hidden />
          <span>Search</span>
          <span className="ml-auto flex gap-0.5">
            <Kbd>⌘</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>

        <nav aria-label="Main" className="-mx-1 mt-3 hidden min-h-0 flex-1 space-y-4 overflow-y-auto px-1 pb-2 no-scrollbar [mask-image:linear-gradient(to_bottom,black_calc(100%-20px),transparent)] lg:block">
          <ul className="space-y-px">
            {PAGES.map((t) => (
              <li key={t.href}>
                <PageLink href={t.href} label={t.label} icon={FLEET_ICONS[t.href]} on={scope.kind === "fleet" && fleet === t.href} />
              </li>
            ))}
          </ul>

          <Group title="Servers" href="/servers" on={pathname === "/servers"} add={{ href: "/servers/new", label: "Add server" }} more={machines.hidden} empty={servers.length === 0 ? { href: "/servers/new", label: "Add a server" } : undefined}>
            {machines.shown.map((m) => {
              const open = scope.kind === "server" && m.key === scope.server;
              return (
                <Item key={m.key} label={m.label} href={m.href} tone={m.tone} hint={m.hint} open={open} icon={<ICONS.server className={cn("size-4", open ? "text-accent-text" : "text-faint")} aria-hidden />}>
                  {open && <SubPages pages={pages} label={`Pages of ${m.label}`} />}
                </Item>
              );
            })}
          </Group>

          <Group title="Projects" href="/projects" on={pathname === "/projects"} add={{ href: "/projects/new", label: "New project" }} more={projects.hidden} empty={health.loaded && health.projects.length === 0 ? { href: "/projects/new", label: "New project" } : undefined}>
            {!health.loaded && projects.shown.length === 0 && [0, 1, 2].map((i) => <li key={i} aria-hidden className="skeleton mx-2 my-2 h-4" />)}
            {projects.shown.map((p) => {
              const open = scope.kind === "project" && p.key === scope.project;
              return (
                <Item key={p.key} label={p.label} href={p.href} tone={p.tone} hint={p.hint} open={open} icon={<AppTile name={p.label} size="xs" className="-ml-0.5" />}>
                  {open && <SubPages pages={pages} label={`Pages of ${p.label}`} />}
                </Item>
              );
            })}
          </Group>

          <ul>
            <li>
              <PageLink href="/settings" label="Settings" icon={ICONS.settings} on={inSettings && activeSettingsTab(pathname) === null} open={inSettings} />
              {inSettings && <SubPages pages={pages} label="Settings sections" />}
            </li>
          </ul>
        </nav>

        <div className="mt-auto hidden shrink-0 pt-2 lg:block">
          <AccountMenu version={version} update={update} openShortcuts={palette.openShortcuts} />
        </div>
      </aside>
      <Dock active={scope.kind === "project" ? "/projects" : scope.kind === "server" ? "/servers" : fleet} />
    </>
  );
}

function PageLink({ href, label, icon: Icon, on, open = false }: { href: string; label: string; icon: (typeof ICONS)[keyof typeof ICONS]; on: boolean; open?: boolean }) {
  return (
    <Link href={href} aria-current={on ? "page" : undefined} className={cn(ROW, open && !on ? "text-fg hover:bg-raised" : rowTone(on))}>
      <Icon className={cn("size-4 shrink-0", on || open ? "text-accent-text" : "text-faint")} aria-hidden />
      <span className="truncate">{label}</span>
    </Link>
  );
}

/** A list of things (the servers, the projects) under its name, which opens the page of all of them. */
function Group({ title, href, on, add, more, empty, children }: { title: string; href: string; on: boolean; add: { href: string; label: string }; more: number; empty?: { href: string; label: string }; children: ReactNode }) {
  return (
    <section aria-label={title} className="group/group">
      <div className="relative mb-0.5">
        <Link
          href={href}
          aria-current={on ? "page" : undefined}
          className={cn("flex h-7 items-center rounded-md px-2 text-xs font-semibold transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset", on ? "bg-knob text-fg shadow-knob" : "text-faint hover:bg-raised hover:text-fg")}
        >
          {title}
        </Link>
        <Tooltip content={add.label} side="right">
          <Link href={add.href} aria-label={add.label} className="absolute top-0 right-0 flex size-7 items-center justify-center rounded-md text-faint transition-opacity outline-none group-hover/group:opacity-100 hover:bg-raised hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset [@media(hover:hover)]:opacity-0">
            <PlusIcon className="size-3.5" aria-hidden />
          </Link>
        </Tooltip>
      </div>
      <ul className="space-y-px">
        {children}
        {empty && (
          <li>
            <Link href={empty.href} className={cn(ROW, "text-accent-text hover:bg-raised")}>
              <PlusIcon className="size-4 shrink-0" aria-hidden />
              {empty.label}
            </Link>
          </li>
        )}
        {more > 0 && (
          <li>
            <Link href={href} className={cn(ROW, "font-normal text-faint hover:bg-raised hover:text-fg")}>
              <span className="pl-[26px]">{more} more</span>
            </Link>
          </li>
        )}
      </ul>
    </section>
  );
}

function Item({ label, href, tone, hint, icon, open, children }: { label: string; href: string; tone: Tone; hint: string; icon: ReactNode; open: boolean; children?: ReactNode }) {
  return (
    <li>
      <Link href={href} className={cn(ROW, open ? "text-fg hover:bg-raised" : rowTone(false))}>
        <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <StatusDot tone={tone} label={hint} className="size-[7px]" />
      </Link>
      {children}
    </li>
  );
}

/**
 * The pages of what is open, under its name. The ones opened now and then are behind *More*, except the one that is open and
 * those that need a look.
 */
function SubPages({ pages, label }: { pages: TabLink[]; label: string }) {
  const [all, setAll] = useState(false);
  const foldable = pages.some((t) => t.more);
  const shown = pages.filter((t) => all || !t.more || t.active || t.attention);
  return (
    <ul aria-label={label} className="mt-px mb-2 ml-[15px] space-y-px border-l pl-2">
      {shown.map((t) => (
        <li key={t.href}>
          <Link href={t.href} aria-current={t.active ? "page" : undefined} className={cn(ROW, "h-7", rowTone(t.active ?? false))}>
            {t.icon && <span className={cn("shrink-0 [&_svg]:size-3.5", t.active ? "text-accent-text" : "text-faint")}>{t.icon}</span>}
            <span className="min-w-0 flex-1 truncate">{t.label}</span>
            {t.attention && <span role="img" aria-label="Needs a look" className={cn("size-1.5 rounded-full", t.attention === "danger" ? "bg-danger" : "bg-warning")} />}
            {t.count !== undefined && <span className="tabular text-xs font-normal text-faint">{t.count}</span>}
          </Link>
        </li>
      ))}
      {foldable && (all || shown.length < pages.length) && (
        <li>
          <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={cn(ROW, "h-7 cursor-pointer font-normal text-faint hover:bg-raised hover:text-fg")}>
            {all ? "Less" : "More"}
            <ChevronDownIcon aria-hidden className={cn("size-3.5 transition-transform", all && "rotate-180")} />
          </button>
        </li>
      )}
    </ul>
  );
}

/** The pages of the fleet on a narrow screen, as a dock: the one that is open has a dot under it. */
function Dock({ active }: { active: string | null }) {
  return (
    <nav aria-label="Main" className="glass fixed inset-x-0 bottom-[max(12px,env(safe-area-inset-bottom))] z-40 mx-auto flex w-fit gap-0.5 rounded-xl bg-glass p-1.5 shadow-pop lg:hidden">
      {FLEET_TABS.map((t) => {
        const Icon = FLEET_ICONS[t.href];
        const on = t.href === active;
        return (
          <Link key={t.href} href={t.href} aria-label={t.label} aria-current={on ? "page" : undefined} className={cn("relative flex size-11 items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-accent", on ? "bg-knob text-accent-text shadow-knob" : "text-muted active:bg-raised")}>
            <Icon className="size-5" aria-hidden />
            {on && <span aria-hidden className="absolute bottom-1 size-1 rounded-full bg-accent" />}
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

function scopePages(scope: Scope, pathname: string, health: FleetHealth, badges: TabBadges | null, server: string | null): TabLink[] {
  if (scope.kind === "project") {
    const query = server ? `?server=${encodeURIComponent(server)}` : "";
    // Any page of the project that is not a tab (a service, a deployment) belongs to Services.
    const current = activeProjectTab(pathname, scope.project);
    return projectTabs(scope.project, badges?.counts ?? {}).map((t) => ({ href: `${t.href}${query}`, label: t.label, count: t.count, attention: badges?.attention[t.id], active: t.id === current, more: t.more }));
  }
  if (scope.kind === "server") {
    const machine = health.servers[scope.server]?.machine ?? false;
    // The agent's update and uninstall pages are reached from Settings: they light it.
    const current = /\/(update|uninstall)$/.test(pathname) ? "settings" : activeServerTab(pathname, scope.server);
    return serverTabs(scope.server, machine).map((t) => ({ href: t.href, label: t.label, active: t.id === current, more: t.more }));
  }
  return [];
}
