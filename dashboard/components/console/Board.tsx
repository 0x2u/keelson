"use client";

import { useEffect, useRef } from "react";
import { LevelStrip } from "@/components/console/pane";
import { ServerStatusBadge } from "@/components/kit/status";
import { KIND_ICONS } from "@/components/service/nav";
import { StatusBadge, StatusDot } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/form";
import { RelativeTime } from "@/components/ui/time";
import type { GroupBy, Operation, Unit, UnitGroup } from "@/lib/console-core";
import { isStamp, versionOf } from "@/lib/image-ref-core";
import type { ServerRow } from "@/lib/servers-view-core";
import { cn } from "@/lib/utils";

/** The choice of a server, among the keys of units. */
export const serverKey = (id: string): string => `server:${id}`;

/** A project, among the keys of what a menu can be about. */
export const projectKey = (name: string): string => `project:${name}`;

/** A commit as a version: as short as people write it. */
const SHA = /^([0-9a-f]{7})[0-9a-f]{5,}$/;

const HEAD = "narrow sticky top-0 z-10 h-7 border-b bg-surface px-2 text-left text-xs font-normal text-faint";
const CELL = "border-b px-2";

/**
 * Every service of the fleet, a line each, under its server (or its project). The order never follows the state, so that a line
 * is always where it was; what is not fine is marked at the edge of its line, and the filters above bring it alone.
 */
export function Board({
  groups,
  by,
  rows,
  operations,
  selected,
  marked,
  onSelect,
  onMark,
}: {
  groups: readonly UnitGroup[];
  by: GroupBy;
  rows: readonly ServerRow[];
  operations: ReadonlyMap<string, Operation>;
  selected: string | undefined;
  marked: ReadonlySet<string>;
  onSelect: (key: string) => void;
  onMark: (keys: readonly string[], on: boolean) => void;
}) {
  const body = useRef<HTMLTableElement>(null);
  // The line picked from the keyboard, or from an alarm, may be out of sight.
  useEffect(() => {
    body.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const columns = by === "project" ? 7 : 6;
  return (
    <table ref={body} aria-label="Services" className="w-full border-separate border-spacing-0 text-[13px]">
      <thead>
        <tr>
          <th scope="col" className={cn(HEAD, "w-9 pl-3")}>
            <span className="sr-only">Pick several</span>
          </th>
          <th scope="col" className={HEAD}>Service</th>
          <th scope="col" className={cn(HEAD, "max-sm:hidden")}>Environment</th>
          {by === "project" && <th scope="col" className={cn(HEAD, "max-md:hidden")}>Server</th>}
          <th scope="col" className={HEAD}>State</th>
          <th scope="col" className={cn(HEAD, "max-md:hidden")}>Serves</th>
          <th scope="col" className={cn(HEAD, "pr-3 text-right max-sm:hidden")}>Changed</th>
        </tr>
      </thead>
      {groups.map((g) => (
        <tbody key={g.key} aria-label={g.name}>
          <GroupRow group={g} row={by === "server" ? rows.find((r) => r.id === g.key) : undefined} columns={columns} selected={selected} marked={marked} onSelect={onSelect} onMark={onMark} />
          {g.units.map((u) => (
            <UnitRow key={u.key} unit={u} by={by} operation={operations.get(u.key)} selected={u.key === selected} marked={marked.has(u.key)} onSelect={onSelect} onMark={onMark} />
          ))}
        </tbody>
      ))}
    </table>
  );
}

function GroupRow({ group, row, columns, selected, marked, onSelect, onMark }: { group: UnitGroup; row?: ServerRow; columns: number; selected: string | undefined; marked: ReadonlySet<string>; onSelect: (key: string) => void; onMark: (keys: readonly string[], on: boolean) => void }) {
  const keys = group.units.map((u) => u.key);
  const n = keys.filter((k) => marked.has(k)).length;
  const on = selected === serverKey(group.key);
  return (
    <tr data-menu={row ? serverKey(group.key) : projectKey(group.key)} aria-selected={row ? on : undefined} className={cn("relative h-9", on ? "bg-accent-soft shadow-[inset_2px_0_0_var(--accent)]" : "bg-raised", row && !on && "hover:bg-raised-strong")}>
      <td className={cn(CELL, "relative z-10 pl-3")}>{keys.length > 0 && <Checkbox checked={n === 0 ? false : n === keys.length ? true : "indeterminate"} onCheckedChange={(next) => onMark(keys, next === true)} aria-label={`Pick every service of ${group.name}`} />}</td>
      <th scope="rowgroup" colSpan={columns - 1} className={cn(CELL, "pr-3 text-left font-normal")}>
        <div className="flex items-center gap-3">
          {row ? (
            <button type="button" onClick={() => onSelect(serverKey(group.key))} className="min-w-0 truncate font-semibold outline-none after:absolute after:inset-0 focus-visible:underline focus-visible:underline-offset-4">
              {group.name}
            </button>
          ) : (
            <span className="min-w-0 truncate font-semibold">{group.name}</span>
          )}
          {row && (row.reach !== "up" || row.verdict.tone !== "success") && <ServerStatusBadge reach={row.reach} machine={row.machine} attention={row.reach === "up" ? row.verdict : undefined} />}
          {row && <LevelStrip row={row} className="ml-auto max-xl:hidden" />}
        </div>
      </th>
    </tr>
  );
}

function UnitRow({ unit: u, by, operation, selected, marked, onSelect, onMark }: { unit: Unit; by: GroupBy; operation?: Operation; selected: boolean; marked: boolean; onSelect: (key: string) => void; onMark: (keys: readonly string[], on: boolean) => void }) {
  const Icon = KIND_ICONS[u.kind];
  const loud = u.view.tone === "danger" || u.view.tone === "warning";
  return (
    <tr
      data-unit={u.key}
      data-menu={u.key}
      aria-selected={selected}
      className={cn(
        "relative h-8 scroll-mt-16",
        selected ? "bg-accent-soft shadow-[inset_2px_0_0_var(--accent)]" : marked ? "bg-raised" : "hover:bg-raised",
        !selected && u.view.tone === "danger" && "shadow-[inset_2px_0_0_var(--danger)]",
        !selected && u.view.tone === "warning" && "shadow-[inset_2px_0_0_var(--warning)]",
      )}
    >
      <td className={cn(CELL, "relative z-10 pl-3")}>
        <Checkbox checked={marked} onCheckedChange={(next) => onMark([u.key], next === true)} aria-label={`Pick ${u.ref.project}/${u.ref.service} in ${u.ref.env}`} />
      </td>
      <td className={cn(CELL, "w-[60%] max-w-0 sm:w-[38%] md:w-[30%]")}>
        <button type="button" onClick={() => onSelect(u.key)} className="flex w-full min-w-0 items-center gap-2 text-left outline-none after:absolute after:inset-0 focus-visible:underline focus-visible:underline-offset-4">
          <Icon className="size-3.5 shrink-0 text-faint" aria-hidden />
          <span className="truncate">
            {by === "server" && <span className="text-muted">{u.ref.project} / </span>}
            <span className="font-medium">{u.ref.service}</span>
            {u.ref.env !== "production" && <span className="ml-2 text-xs text-muted sm:hidden">{u.ref.env}</span>}
          </span>
        </button>
      </td>
      <td className={cn(CELL, "max-sm:hidden", u.ref.env === "production" ? "" : "text-muted")}>{u.ref.env}</td>
      {by === "project" && <td className={cn(CELL, "text-muted max-md:hidden")}>{u.serverName}</td>}
      <td className={cn(CELL, "whitespace-nowrap")}>
        <span className="flex items-center gap-2">
          {operation ? <StatusBadge view={operation.view} /> : <StatusBadge view={u.view} className={cn(!loud && "text-muted")} />}
          {u.alarm && !loud && !operation && <StatusDot tone={u.alarm === "critical" ? "danger" : "warning"} label="Has an alarm" className="relative z-10" />}
          {u.replicas && (
            <span className="text-xs text-muted tabular" title={`${u.replicas.items.filter((r) => r.state === "serving").length} of ${u.replicas.items.length} replicas serve`}>
              {u.replicas.items.filter((r) => r.state === "serving").length}/{u.replicas.items.length}
            </span>
          )}
        </span>
      </td>
      <td className={cn(CELL, "w-[36%] max-w-0 truncate text-xs text-muted max-md:hidden")} title={u.commit?.title}>
        {u.version && !u.run && (isStamp(u.version) ? "Files" : <span className="font-mono">{versionOf(u.version).replace(SHA, "$1")}</span>)}
        {u.commit && <span className="ml-2">{u.commit.title}</span>}
      </td>
      <td className={cn(CELL, "narrow pr-3 text-right text-xs whitespace-nowrap text-faint max-sm:hidden")}>{u.run ? u.run.lastRun && <RelativeTime at={u.run.lastRun.startedAt} /> : u.changedAt && <RelativeTime at={u.changedAt} />}</td>
    </tr>
  );
}
