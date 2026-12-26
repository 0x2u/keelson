"use client";

import { BellOffIcon, CheckSquareIcon, CopyIcon, ExternalLinkIcon, FolderPlusIcon, PlayIcon, PlusIcon, SquareIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { BULK_ACTIONS, type BulkAsk } from "@/components/console/BulkPanel";
import { LETTER, placed } from "@/components/console/Keys";
import { projectLinks, serverLinks, unitLinks, type MenuLink, type MenuLinks } from "@/components/console/menu-links";
import { useUnitControls } from "@/components/console/Panel";
import { putAside } from "@/components/home/AsideControls";
import { useRunNow } from "@/components/jobs/RunJobButton";
import { useAccess, useCan } from "@/components/kit/access";
import { useOpAction } from "@/components/kit/actions";
import { copyText } from "@/components/ui/code";
import { ICONS } from "@/components/ui/icons";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  MenuShortcut,
} from "@/components/ui/overlay";
import { reachable, type Reach } from "@/lib/access-core";
import { ASIDE_FOR, ASIDE_LABELS } from "@/lib/attention-aside-core";
import { bulkTargets, type Alarm, type GroupBy, type Show, type Unit } from "@/lib/console-core";
import { newProjectHref } from "@/lib/nav-core";
import type { ServerRow } from "@/lib/servers-view-core";

// The menu of a right click: of a service, a server, a project, and on the console of what is picked or the board itself. It
// has what the panel and the pages have, one press away, and nothing they lack: an action opens the same dialog as its button.
// Off the console (components/shell/RightClick.tsx) nothing is picked, so there is no `onMark`, and what the pointer was on
// (a link, the buttons of a line) comes first, as `lead`.

type Mark = (keys: readonly string[], on: boolean) => void;

export function Entry({ icon: Icon, children, hint, note, onSelect, tone, disabled, action }: { icon: LucideIcon; children: ReactNode; hint?: string; /** Why it is off. */ note?: string; onSelect: () => void; tone?: "danger"; disabled?: boolean; action?: string }) {
  return (
    <ContextMenuItem disabled={disabled} onSelect={onSelect} tone={disabled ? undefined : tone} data-action={action}>
      <Icon aria-hidden />
      <span className="min-w-0 flex-1">
        {children}
        {disabled && note && <span className="block text-xs leading-4">{note}</span>}
      </span>
      {hint && !disabled && <MenuShortcut className="uppercase max-lg:hidden">{hint}</MenuShortcut>}
    </ContextMenuItem>
  );
}

export function Links({ links }: { links: MenuLinks["pages"] }) {
  return links.map((l) => (
    <ContextMenuItem key={l.href} asChild>
      <Link href={l.href}>
        <l.icon aria-hidden />
        <span className="min-w-0 flex-1 truncate">{l.label}</span>
      </Link>
    </ContextMenuItem>
  ));
}

/** What every menu ends with: the settings, then the other pages and the values to copy, each folded. */
function Ways({ links, first }: { links: MenuLinks; first?: boolean }) {
  return (
    <>
      {links.settings.length > 0 && (
        <>
          {!first && <ContextMenuSeparator />}
          <Links links={links.settings} />
        </>
      )}
      <ContextMenuSeparator />
      {links.pages.length > 0 && (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <ICONS.overview aria-hidden /> Go to
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <Links links={links.pages} />
          </ContextMenuSubContent>
        </ContextMenuSub>
      )}
      <ContextMenuSub>
        <ContextMenuSubTrigger>
          <CopyIcon aria-hidden /> Copy
        </ContextMenuSubTrigger>
        <ContextMenuSubContent>
          {links.copy.map((c) => (
            <ContextMenuItem key={c.label} onSelect={() => void copyText(c.value)}>
              {c.label}
              <span className="ml-auto max-w-48 truncate pl-4 font-mono text-[11px] text-faint">{c.value}</span>
            </ContextMenuItem>
          ))}
        </ContextMenuSubContent>
      </ContextMenuSub>
    </>
  );
}

/** Hides the alarms about the thing, for as long as chosen. */
function Aside({ alarms }: { alarms: readonly Alarm[] }) {
  const op = useOpAction();
  if (alarms.length === 0) return null;
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger disabled={op.pending}>
        <BellOffIcon aria-hidden /> {alarms.length === 1 ? "Hide its alarm" : `Hide its ${alarms.length} alarms`}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent>
        {ASIDE_FOR.map((how) => (
          <ContextMenuItem key={how} onSelect={() => op.run(putAside(alarms.map((a) => a.item.id), how))}>
            {ASIDE_LABELS[how]}
          </ContextMenuItem>
        ))}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

function PickAll({ units, marked, onMark }: Picking) {
  if (units.length === 0) return null;
  const all = units.every((u) => marked.has(u.key));
  return (
    <Entry icon={CheckSquareIcon} onSelect={() => onMark(units.map((u) => u.key), !all)}>
      {all ? "Leave them out" : units.length === 1 ? "Pick it" : `Pick all ${units.length}`}
    </Entry>
  );
}

/** The menu of a service. It stays mounted when the menu is closed: the dialog an action opened is in it. */
export function UnitMenu({ unit, alarms, lead, marked = false, onMark }: { unit: Unit; alarms: readonly Alarm[]; lead?: ReactNode; marked?: boolean; onMark?: Mark }) {
  const access = useAccess();
  const may = useCan("deploy");
  const { controls, dialogs } = useUnitControls(unit);
  const { run } = unit;
  const now = useRunNow(unit.serverId, unit.ref, run?.kind ?? "job");
  const links = unitLinks(unit, access);
  const acts = may && (run !== undefined || controls.length > 0);
  const blocked = run && (unit.canDeploy ? run.blocked : unit.reachable ? "Read-only server" : `${unit.serverName} does not answer.`);
  return (
    <>
      <ContextMenuContent aria-label={`Menu of ${unit.ref.service}`}>
        <ContextMenuLabel className="truncate">
          {unit.ref.project} / <span className="text-fg">{unit.ref.service}</span>
          {unit.ref.env !== "production" && ` (${unit.ref.env})`}
        </ContextMenuLabel>
        {lead}
        {acts &&
          (run ? (
            <Entry icon={run.kind === "backup" ? ICONS.backup : PlayIcon} disabled={now.pending || blocked !== null} note={blocked ?? undefined} onSelect={now.run} action="run">
              {now.label}
            </Entry>
          ) : (
            placed(controls).map((c) => (
              <Entry key={c.id} icon={c.icon} hint={onMark && LETTER[c.id]} disabled={!c.enabled} note={c.note ?? "Not available"} tone={c.tone} onSelect={c.press} action={c.id}>
                {c.label}
              </Entry>
            ))
          ))}
        {unit.hosts.length > 0 && acts && <ContextMenuSeparator />}
        {unit.hosts.slice(0, 4).map((h) => (
          <ContextMenuItem key={h} asChild>
            <a href={`https://${h}`} target="_blank" rel="noreferrer">
              <ExternalLinkIcon aria-hidden />
              <span className="min-w-0 truncate">Open {h}</span>
            </a>
          </ContextMenuItem>
        ))}
        <Ways links={links} first={!acts && unit.hosts.length === 0} />
        {(onMark || alarms.length > 0) && <ContextMenuSeparator />}
        {onMark && (
          <Entry icon={CheckSquareIcon} hint="x" onSelect={() => onMark([unit.key], !marked)}>
            {marked ? "Leave it out" : "Pick, to act on several"}
          </Entry>
        )}
        <Aside alarms={alarms} />
      </ContextMenuContent>
      {dialogs}
    </>
  );
}

/** What the console adds to the menu of a server or a project: its services, to pick them all. */
export interface Picking {
  units: readonly Unit[];
  marked: ReadonlySet<string>;
  onMark: Mark;
}

export function ServerMenu({ row, alarms, lead, picking }: { row: ServerRow; alarms: readonly Alarm[]; lead?: ReactNode; picking?: Picking }) {
  return (
    <ContextMenuContent aria-label={`Menu of ${row.name}`}>
      <ContextMenuLabel className="truncate text-fg">{row.name}</ContextMenuLabel>
      {lead}
      <Ways links={serverLinks(row, useAccess())} first />
      {((picking && picking.units.length > 0) || alarms.length > 0) && <ContextMenuSeparator />}
      {picking && <PickAll {...picking} />}
      <Aside alarms={alarms} />
    </ContextMenuContent>
  );
}

export function ProjectMenu({ name, lead, picking }: { name: string; lead?: ReactNode; picking?: Picking }) {
  return (
    <ContextMenuContent aria-label={`Menu of ${name}`}>
      <ContextMenuLabel className="truncate text-fg">{name}</ContextMenuLabel>
      {lead}
      <Ways links={projectLinks(name, useAccess())} first />
      {picking && picking.units.length > 0 && <ContextMenuSeparator />}
      {picking && <PickAll {...picking} />}
    </ContextMenuContent>
  );
}

/** The menu of what is picked: the panel of the choice asks and does it. */
export function PickedMenu({ units, asking, onAsk, onClear }: { units: readonly Unit[]; asking: BulkAsk; onAsk: (ask: BulkAsk) => void; onClear: () => void }) {
  const may = useCan("deploy");
  const going = asking === "going";
  return (
    <ContextMenuContent aria-label="Menu of the services picked">
      <ContextMenuLabel>{units.length} picked</ContextMenuLabel>
      {may &&
        BULK_ACTIONS.map((a) => {
          const n = bulkTargets(units, a.id).length;
          return (
            <Entry key={a.id} icon={a.icon} tone={a.danger ? "danger" : undefined} disabled={n === 0 || going} note={going ? "Another action is under way." : "None of them can."} onSelect={() => onAsk(a.id)} action={`bulk-${a.id}`}>
              {a.label} {n > 0 && n}
            </Entry>
          );
        })}
      {may && <ContextMenuSeparator />}
      <Entry icon={SquareIcon} disabled={going} onSelect={onClear}>
        Clear the choice
      </Entry>
    </ContextMenuContent>
  );
}

/** What can be added, from where there is nothing. */
export const addLinks = (access: Reach): MenuLink[] =>
  [
    { label: "New project", href: newProjectHref(), icon: FolderPlusIcon },
    { label: "Add server", href: "/servers/new", icon: PlusIcon },
  ].filter((l) => reachable(access, l.href));

/** The menu of the board, where there is no line: how it is cut, and what can be added. */
export function BoardMenu({ shows, show, by, onShow, onBy }: { shows: readonly { id: Show; label: string }[]; show: Show; by: GroupBy; onShow: (show: Show) => void; onBy: (by: GroupBy) => void }) {
  const access = useAccess();
  const add = addLinks(access);
  return (
    <ContextMenuContent aria-label="Menu of the board">
      <Links links={add} />
      {add.length > 0 && <ContextMenuSeparator />}
      <ContextMenuLabel>Show</ContextMenuLabel>
      <ContextMenuRadioGroup value={show} onValueChange={(v) => onShow(v as Show)}>
        {shows.map((s) => (
          <ContextMenuRadioItem key={s.id} value={s.id}>
            {s.label}
          </ContextMenuRadioItem>
        ))}
      </ContextMenuRadioGroup>
      <ContextMenuSeparator />
      <ContextMenuRadioGroup value={by} onValueChange={(v) => onBy(v as GroupBy)}>
        <ContextMenuRadioItem value="server">By server</ContextMenuRadioItem>
        <ContextMenuRadioItem value="project">By project</ContextMenuRadioItem>
      </ContextMenuRadioGroup>
    </ContextMenuContent>
  );
}
