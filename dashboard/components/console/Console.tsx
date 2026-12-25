"use client";

import { SearchIcon, XIcon } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Board, serverKey } from "@/components/console/Board";
import { BulkPanel } from "@/components/console/BulkPanel";
import { Dock } from "@/components/console/Dock";
import { useLetters } from "@/components/console/Keys";
import { PaneBar } from "@/components/console/pane";
import { ServerPanel, UnitPanel } from "@/components/console/Panel";
import { StayHere } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/code";
import { Input } from "@/components/ui/form";
import { SEGMENT, SEGMENTS, segmentTone } from "@/components/ui/segments";
import type { AsideItem } from "@/lib/attention-aside-core";
import { firstUnit, grouped, lastFailure, matches, shows, type Alarm, type GroupBy, type Operation, type Show, type Unit } from "@/lib/console-core";
import type { ServerRow } from "@/lib/servers-view-core";
import { cn } from "@/lib/utils";

const SHOWS: { id: Show; label: string }[] = [
  { id: "all", label: "All" },
  { id: "attention", label: "Needs a look" },
  { id: "moving", label: "Under way" },
  { id: "stopped", label: "Stopped" },
];

/** Writes a parameter of the address in place: what is picked and how the board is cut can be linked to, and is there after a reload. */
function setParam(name: string, value: string | null) {
  const url = new URL(window.location.href);
  if (value === null) url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  window.history.replaceState(null, "", url);
}

/**
 * The console: the board of every service, the panel with the controls of the one that is picked and its log, and under the
 * board the alarms and the operations. Nothing here leaves the page: an action is pressed, asked again, and its effect is seen
 * in the same place.
 */
export function Console({ units, rows, alarms, aside, operations, since, actions, notice }: { units: Unit[]; rows: ServerRow[]; alarms: Alarm[]; aside: AsideItem[]; operations: Operation[]; since: number | null; actions?: ReactNode; notice?: ReactNode }) {
  const router = useRouter();
  const params = useSearchParams();
  const asked = params.get("on") ?? undefined;
  // What it opens on is chosen once: an alarm that comes later does not take the hand off what is being worked on.
  const [selected, setSelected] = useState<string | undefined>(() => asked ?? firstUnit(units, alarms, operations));
  /** On a narrow screen the panel covers the board, so it opens on a choice only. */
  const [open, setOpen] = useState(asked !== undefined);
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const by: GroupBy = params.get("by") === "project" ? "project" : "server";
  const show = SHOWS.find((s) => s.id === params.get("show"))?.id ?? "all";

  const live = useMemo(() => new Map(operations.filter((o) => o.live).reverse().map((o) => [o.unit, o])), [operations]);
  const moving = useMemo(() => new Set(live.keys()), [live]);
  const known = useMemo(() => new Set(units.map((u) => u.key)), [units]);
  const groups = useMemo(() => {
    const cut = grouped(units.filter((u) => shows(u, show, moving) && matches(u, query)), by);
    // A server that holds nothing yet, or whose services are not known, still has its line.
    const bare = by === "server" && show === "all" && query === "" ? rows.filter((r) => !units.some((u) => u.serverId === r.id)).map((r) => ({ key: r.id, name: r.name, units: [] })) : [];
    return [...cut, ...bare].sort((a, b) => a.name.localeCompare(b.name));
  }, [units, rows, show, moving, query, by]);
  const picked = units.filter((u) => marked.has(u.key));
  const unit = units.find((u) => u.key === selected);
  const row = rows.find((r) => serverKey(r.id) === selected);

  // The address follows the choice, a moment later: the keys go through the lines faster than an address may change.
  useEffect(() => {
    if (!open || selected === undefined) return;
    const t = setTimeout(() => setParam("on", selected), 300);
    return () => clearTimeout(t);
  }, [open, selected]);

  function go(key: string) {
    setSelected(key);
    setOpen(true);
  }
  /** A press on a line is a choice of that one alone; the keys go through the lines and leave the ones that are marked. */
  function pick(key: string) {
    go(key);
    if (marked.size > 0) setMarked(new Set());
  }
  function mark(keys: readonly string[], on: boolean) {
    setMarked((was) => {
      const next = new Set(was);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  }
  function close() {
    setOpen(false);
    setParam("on", null);
  }

  useLetters((key, e) => {
    const lines = groups.flatMap((g) => [...(by === "server" ? [serverKey(g.key)] : []), ...g.units.map((u) => u.key)]);
    const at = selected === undefined ? -1 : lines.indexOf(selected);
    // The arrows belong to what has the focus (a log scrolls with them); on the page itself and on the board they go through the lines.
    const free = !(e.target instanceof HTMLElement && e.target.closest('[role="log"]'));
    if ((key === "j" || (key === "ArrowDown" && free)) && lines.length > 0) go(lines[Math.min(lines.length - 1, at + 1)]);
    else if ((key === "k" || (key === "ArrowUp" && free)) && lines.length > 0) go(lines[Math.max(0, at - 1)]);
    else if (key === "x" && unit) mark([unit.key], !marked.has(unit.key));
    else if (key === "/") search.current?.focus();
    else if (key === "o" && (unit || row)) router.push(unit ? (unit.run?.href ?? unit.href) : `/servers/${encodeURIComponent((row as ServerRow).id)}`);
    else if (key === "Escape" && marked.size > 0) setMarked(new Set());
    else if (key === "Escape" && open) close();
    else return;
    e.preventDefault();
  });

  const panelOpen = open || picked.length > 0;
  return (
    <StayHere>
      <div data-console className="flex min-h-0 flex-col lg:h-[calc(100dvh-1.75rem)]">
        <PaneBar className="h-auto flex-wrap gap-y-2 bg-canvas py-2">
          <h1 className="text-[15px] font-semibold">Console</h1>
          <div role="group" aria-label="Show" className={SEGMENTS}>
            {SHOWS.map((s) => {
              const n = units.filter((u) => shows(u, s.id, moving)).length;
              return (
                <button key={s.id} type="button" aria-pressed={show === s.id} onClick={() => setParam("show", s.id === "all" ? null : s.id)} className={cn(SEGMENT, segmentTone(show === s.id))}>
                  {s.label}
                  <span className={cn("font-normal tabular", s.id === "attention" && n > 0 ? "text-warning-text" : s.id === "moving" && n > 0 ? "text-info-text" : show === s.id ? "text-muted" : "text-faint")}>{n}</span>
                </button>
              );
            })}
          </div>
          <div className="relative min-w-40 flex-1 lg:max-w-72">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
            <Input
              ref={search}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                setQuery("");
                e.currentTarget.blur();
              }}
              placeholder="Filter: name, host, server, version"
              aria-label="Filter the services"
              className="h-8 pr-8 pl-8 text-[13px]"
            />
            {query === "" ? (
              <Kbd className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 max-lg:hidden">/</Kbd>
            ) : (
              <Button variant="ghost" size="icon-xs" className="absolute top-1/2 right-0.5 -translate-y-1/2 active:-translate-y-1/2" aria-label="Clear the filter" onClick={() => setQuery("")}>
                <XIcon />
              </Button>
            )}
          </div>
          <div role="group" aria-label="Group by" className={cn(SEGMENTS, "max-sm:hidden")}>
            {(["server", "project"] as const).map((g) => (
              <button key={g} type="button" aria-pressed={by === g} onClick={() => setParam("by", g === "server" ? null : g)} className={cn(SEGMENT, segmentTone(by === g))}>
                By {g}
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2">{actions}</div>
        </PaneBar>
        {notice}
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 bg-surface lg:overflow-y-auto">
              {groups.length > 0 ? (
                <Board groups={groups} by={by} rows={rows} operations={live} selected={selected} marked={marked} onSelect={pick} onMark={mark} />
              ) : (
                <div className="flex items-center gap-3 px-4 py-6 text-[13px] text-muted">
                  {query !== "" ? `Nothing matches “${query}”.` : show === "attention" ? "Nothing needs a look." : show === "moving" ? "Nothing is under way." : show === "stopped" ? "Nothing is stopped." : "No service yet: create a project and deploy it."}
                  {(query !== "" || show !== "all") && (
                    <Button
                      size="xs"
                      onClick={() => {
                        setQuery("");
                        setParam("show", null);
                      }}
                    >
                      Show all
                    </Button>
                  )}
                </div>
              )}
            </div>
            <Dock alarms={alarms} aside={aside} operations={operations} since={since} known={known} selected={selected} onPick={pick} className="shrink-0 max-lg:order-first max-lg:border-t-0 max-lg:border-b" />
          </div>
          <section
            aria-label="Controls"
            data-testid="panel"
            className={cn(
              "flex-col bg-surface lg:flex lg:w-[400px] lg:shrink-0 lg:overflow-y-auto lg:border-l xl:w-[440px] 2xl:w-[520px]",
              "max-lg:fixed max-lg:inset-0 max-lg:z-50 max-lg:overflow-y-auto",
              panelOpen ? "flex" : "hidden",
            )}
          >
            {picked.length > 0 ? (
              <BulkPanel units={picked} onRemove={(key) => mark([key], false)} onClear={() => setMarked(new Set())} />
            ) : unit ? (
              <UnitPanel key={unit.key} unit={unit} operation={live.get(unit.key)} failure={live.has(unit.key) ? undefined : lastFailure(operations, unit.key)} alarms={alarms.filter((a) => a.unit === unit.key)} onClose={close} />
            ) : row ? (
              <ServerPanel key={row.id} row={row} alarms={alarms.filter((a) => a.item.server.id === row.id)} onClose={close} />
            ) : (
              <p className="px-4 py-6 text-[13px] text-muted">Pick a service or a server to see its controls.</p>
            )}
          </section>
        </div>
      </div>
    </StayHere>
  );
}
