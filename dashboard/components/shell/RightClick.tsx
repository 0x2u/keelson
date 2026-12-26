"use client";

import { AppWindowIcon, CopyIcon, MonitorIcon, MoonIcon, SearchIcon, SunIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { addLinks, Entry, Links, ProjectMenu, ServerMenu, UnitMenu } from "@/components/console/ConsoleMenu";
import { useAccess } from "@/components/kit/access";
import { aimAt, type Aim } from "@/components/shell/right-click-aim";
import { FLEET_ICONS } from "@/components/shell/fleet-icons";
import { usePalette } from "@/components/shell/palette";
import { useScopeState } from "@/components/shell/scope";
import { copyText } from "@/components/ui/code";
import { ICONS } from "@/components/ui/icons";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/overlay";
import { reachable } from "@/lib/access-core";
import type { MenuData } from "@/lib/menu-data-core";
import { FLEET_TABS } from "@/lib/nav-core";

/** The menu does not wait longer than this for what can be done to the thing: it opens with its links. */
const PATIENCE_MS = 700;
/** How long a finger rests before the menu gets ready; it opens after 700 ms. */
const REST_MS = 250;

interface About extends Aim {
  data: MenuData | null;
  /** One per opening, so that a menu starts from nothing. */
  id: number;
}

/** What the server knows of the thing; its links need none of it, so a failure costs the actions and nothing else. */
async function read(aim: Aim): Promise<MenuData | null> {
  const { thing } = aim;
  if (thing === null) return null;
  if (thing.kind === "project") return { kind: "project", project: thing.project };
  try {
    const res = await fetch(`/api/fleet/menu?on=${encodeURIComponent(aim.on)}`, { cache: "no-store", signal: AbortSignal.timeout(PATIENCE_MS) });
    if (res.ok) {
      const data = (await res.json()) as MenuData | null;
      if (data) return data;
    }
  } catch {
    // too slow, or away
  }
  return thing.kind === "service" ? { kind: "project", project: thing.ref.project } : null;
}

/**
 * The right click of every page: the menu of the service, the job, the database, the server, the project or the deployment
 * under the pointer; else the buttons of the line, and the menu of what the page is about. The console has its own around its
 * lists (`data-own-menu`). A field, a selected text, a dialog and a link that leaves the dashboard keep the browser's menu, and
 * Shift gives it anywhere. A finger that rests on a line opens it too.
 */
export function RightClick({ children }: { children: ReactNode }) {
  const { owner } = useScopeState();
  const [about, setAbout] = useState<About>({ thing: null, on: "", actions: [], data: null, id: 0 });
  /** The event that opens the menu, once it is known what is in it, is let through. */
  const letting = useRef(false);
  /** The last thing asked for: an answer that comes after another press is dropped. */
  const turn = useRef(0);
  const touch = useRef(false);
  const rest = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(rest.current), []);

  async function prepare(aim: Aim): Promise<boolean> {
    const mine = ++turn.current;
    const data = await read(aim);
    if (mine !== turn.current) return false;
    flushSync(() => setAbout({ ...aim, data, id: mine }));
    return true;
  }

  async function open(aim: Aim, target: Element, at: { clientX: number; clientY: number }) {
    if (!(await prepare(aim))) return;
    letting.current = true;
    // The line may have been drawn again meanwhile: the menu opens where it was asked for all the same.
    (target.isConnected ? target : document.getElementById("main"))?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: at.clientX, clientY: at.clientY }));
    letting.current = false;
  }

  function onContextMenuCapture(e: ReactMouseEvent) {
    if (letting.current || !(e.target instanceof Element) || e.target.closest("[data-own-menu]")) return;
    const aim = e.shiftKey && e.button === 2 ? null : aimAt(e.target, owner, touch.current);
    e.stopPropagation();
    if (aim === null) return;
    e.preventDefault();
    void open(aim, e.target, { clientX: e.clientX, clientY: e.clientY });
  }

  function onPointerDownCapture(e: ReactPointerEvent) {
    touch.current = e.pointerType !== "mouse";
    turn.current++;
    clearTimeout(rest.current);
  }

  /** The long press is the trigger's, which times it: it hears only of a finger on something that has a menu. */
  function onPointerDown(e: ReactPointerEvent) {
    if (e.pointerType === "mouse") return;
    const aim = e.target instanceof Element && !e.target.closest("[data-own-menu]") ? aimAt(e.target, owner, true) : null;
    if (aim === null) e.stopPropagation();
    else rest.current = window.setTimeout(() => void prepare(aim), REST_MS);
  }
  const lift = () => clearTimeout(rest.current);

  const { data } = about;
  const lead = about.id > 0 ? <Lead aim={about} /> : undefined;
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>
        <div>
          <div onContextMenuCapture={onContextMenuCapture} onPointerDownCapture={onPointerDownCapture} onPointerDown={onPointerDown} onPointerUpCapture={lift} onPointerCancelCapture={lift} onPointerMoveCapture={lift}>
            {children}
          </div>
        </div>
      </ContextMenuTrigger>
      {data?.kind === "unit" ? (
        <UnitMenu key={about.id} unit={data.unit} alarms={data.alarms} lead={lead} />
      ) : data?.kind === "server" ? (
        <ServerMenu key={about.id} row={data.row} alarms={data.alarms} lead={lead} />
      ) : data?.kind === "project" ? (
        <ProjectMenu key={about.id} name={data.project} lead={lead} />
      ) : (
        <PlainMenu key={about.id} lead={lead} />
      )}
    </ContextMenu>
  );
}

/** What the pointer was on, before what it is about: the link, the buttons of the line, the value. */
function Lead({ aim }: { aim: Aim }) {
  const { link, actions, text } = aim;
  if (link === undefined && actions.length === 0 && text === undefined) return null;
  return (
    <>
      {actions.map((a, i) => (
        // After the menu has closed: the dialog a button opens keeps the focus.
        <ContextMenuItem key={i} disabled={a.disabled} tone={a.danger && !a.disabled ? "danger" : undefined} onSelect={() => window.setTimeout(() => a.element.click())}>
          <span aria-hidden className="contents" ref={(at) => void (at && a.icon && at.replaceChildren(a.icon.cloneNode(true)))} />
          <span className="min-w-0 flex-1 truncate">{a.label}</span>
        </ContextMenuItem>
      ))}
      {actions.length > 0 && (link !== undefined || text !== undefined) && <ContextMenuSeparator />}
      {link !== undefined && (
        <>
          <ContextMenuItem asChild>
            <a href={link} target="_blank" rel="noreferrer">
              <AppWindowIcon aria-hidden /> Open in a new tab
            </a>
          </ContextMenuItem>
          <Entry icon={CopyIcon} onSelect={() => void copyText(new URL(link, window.location.href).href)}>
            Copy the link
          </Entry>
        </>
      )}
      {text !== undefined && (
        <Entry icon={CopyIcon} onSelect={() => void copyText(text)}>
          <span className="block truncate">
            Copy <span className="font-mono text-xs">{text}</span>
          </span>
        </Entry>
      )}
      <ContextMenuSeparator />
    </>
  );
}

const THEMES = [
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
  { value: "system", label: "As the system", icon: MonitorIcon },
] as const;

/** Where the page is about no one thing: what can be added, the pages, and how the dashboard looks. */
function PlainMenu({ lead }: { lead?: ReactNode }) {
  const access = useAccess();
  const palette = usePalette();
  const { theme, setTheme } = useTheme();
  const add = addLinks(access);
  return (
    <ContextMenuContent aria-label="Menu of the page">
      {lead}
      <Links links={add} />
      {add.length > 0 && <ContextMenuSeparator />}
      <Entry icon={SearchIcon} hint="⌘K" onSelect={() => window.setTimeout(palette.open)}>
        Go to or do
      </Entry>
      <ContextMenuSub>
        <ContextMenuSubTrigger>
          <ICONS.overview aria-hidden /> Go to
        </ContextMenuSubTrigger>
        <ContextMenuSubContent>
          <Links links={FLEET_TABS.filter((t) => reachable(access, t.href)).map((t) => ({ ...t, icon: FLEET_ICONS[t.href] }))} />
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuSub>
        <ContextMenuSubTrigger>
          <SunIcon aria-hidden /> Theme
        </ContextMenuSubTrigger>
        <ContextMenuSubContent>
          <ContextMenuRadioGroup value={theme} onValueChange={setTheme}>
            {THEMES.map((t) => (
              <ContextMenuRadioItem key={t.value} value={t.value}>
                <t.icon aria-hidden /> {t.label}
              </ContextMenuRadioItem>
            ))}
          </ContextMenuRadioGroup>
        </ContextMenuSubContent>
      </ContextMenuSub>
    </ContextMenuContent>
  );
}
