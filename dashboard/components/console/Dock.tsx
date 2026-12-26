"use client";

import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { Fragment, useState } from "react";
import { serverKey } from "@/components/console/Board";
import { PutAside, PutBack } from "@/components/home/AsideControls";
import { splitMessage } from "@/components/home/NeedsAttention";
import { MayLink } from "@/components/kit/access";
import { WithCode } from "@/components/kit/inline-code";
import { StatusDot, StatusText } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SEGMENT, segmentTone } from "@/components/ui/segments";
import { RelativeTime } from "@/components/ui/time";
import type { AsideItem } from "@/lib/attention-aside-core";
import type { Severity } from "@/lib/attention-core";
import type { Alarm, Operation } from "@/lib/console-core";
import { duration } from "@/lib/format";
import { isStamp } from "@/lib/image-ref-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const TONE: Record<Severity, Tone> = { critical: "danger", warning: "warning", info: "info" };
const ROW = "relative flex min-h-8 items-center gap-3 px-3 py-1 text-[13px] hover:bg-raised";
const PICK = "min-w-0 text-left outline-none after:absolute after:inset-0 focus-visible:underline focus-visible:underline-offset-4";

/**
 * Under the board: the alarms, and the operations (what is under way, then the last changes, with a line where the last visit ended). A line picks what it is about, so
 * that the panel shows it with its controls; what is about no service opens its page.
 */
export function Dock({ alarms, aside, operations, since, known, selected, onPick, className }: { alarms: readonly Alarm[]; aside: readonly AsideItem[]; operations: readonly Operation[]; since: number | null; known: ReadonlySet<string>; selected: string | undefined; onPick: (unit: string) => void; className?: string }) {
  const [tab, setTab] = useState<"alarms" | "operations">(alarms.length > 0 ? "alarms" : "operations");
  const [open, setOpen] = useState(true);
  const live = operations.filter((o) => o.live).length;
  const fresh = since === null ? 0 : operations.filter((o) => isNew(o, since)).length;
  const show = (next: typeof tab) => {
    setTab(next);
    setOpen(true);
  };
  return (
    <section aria-label="Alarms and operations" className={cn("flex flex-col border-t bg-surface", open ? "lg:h-60" : "", className)}>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2">
        <button type="button" aria-pressed={open && tab === "alarms"} onClick={() => show("alarms")} className={cn(SEGMENT, segmentTone(open && tab === "alarms"))}>
          Alarms
          <span className={cn("tabular", alarms.some((a) => a.item.severity === "critical") ? "text-danger-text" : alarms.length > 0 ? "text-warning-text" : "text-faint")}>{alarms.length}</span>
        </button>
        <button type="button" aria-pressed={open && tab === "operations"} onClick={() => show("operations")} className={cn(SEGMENT, segmentTone(open && tab === "operations"))}>
          Operations
          <span className={cn("tabular", live > 0 || fresh > 0 ? "text-info-text" : "text-faint")}>{live > 0 ? `${live} under way` : fresh > 0 ? `${fresh} new` : operations.length}</span>
        </button>
        <Button size="icon-xs" variant="ghost" className="ml-auto max-lg:hidden" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? "Fold" : "Unfold"}>
          {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </Button>
      </div>
      {open && <div className="min-h-0 flex-1 overflow-y-auto">{tab === "alarms" ? <AlarmList alarms={alarms} aside={aside} selected={selected} onPick={onPick} /> : <OperationList operations={operations} since={since} known={known} selected={selected} onPick={onPick} />}</div>}
    </section>
  );
}

function AlarmList({ alarms, aside, selected, onPick }: { alarms: readonly Alarm[]; aside: readonly AsideItem[]; selected: string | undefined; onPick: (unit: string) => void }) {
  return (
    <>
      {alarms.length === 0 && <p className="px-3 py-3 text-[13px] text-muted">{aside.length === 0 ? "No alarm: everything is as it should be." : "No other alarm."}</p>}
      <ul className="divide-y" data-testid="alarms">
        {alarms.map(({ item, unit }) => {
          const { what, why } = splitMessage(item.message);
          return (
            <li key={item.id} data-menu={unit ?? serverKey(item.server.id)} data-severity={item.severity} className={cn(ROW, unit !== undefined && unit === selected && "bg-accent-soft hover:bg-accent-soft")}>
              <StatusDot tone={TONE[item.severity]} label={item.severity} />
              {unit !== undefined ? (
                <button type="button" onClick={() => onPick(unit)} className={cn(PICK, "shrink-0 font-medium max-sm:shrink")}>
                  {what}
                </button>
              ) : (
                <MayLink href={item.actions[0].href} className={cn(PICK, "shrink-0 font-medium max-sm:shrink")}>
                  {what}
                </MayLink>
              )}
              <span className="min-w-0 flex-1 truncate text-muted max-sm:hidden" title={why}>
                {why && <WithCode text={why} />}
              </span>
              <span className="narrow shrink-0 text-xs text-faint max-md:hidden">{item.server.name}</span>
              {item.since && <RelativeTime at={item.since} className="narrow w-20 shrink-0 text-right text-xs text-faint max-md:hidden" />}
              <span className="relative z-10 -mr-1.5 ml-auto shrink-0">
                <PutAside id={item.id} name={item.message} />
              </span>
            </li>
          );
        })}
      </ul>
      {aside.length > 0 && (
        <details className="border-t">
          <summary className="cursor-pointer px-3 py-2 text-[13px] text-muted outline-none hover:text-fg focus-visible:text-fg">{aside.length} put aside</summary>
          <ul className="divide-y border-t">
            {aside.map(({ item, until }) => (
              <li key={item.id} className="flex min-h-8 items-center gap-3 px-3 py-1 text-[13px] text-muted">
                <StatusDot tone={TONE[item.severity]} label={item.severity} />
                <span className="min-w-0 flex-1 truncate">{item.message}</span>
                <span className="text-xs text-faint">{until === null ? "until it changes" : <RelativeTime future at={until} />}</span>
                <PutBack id={item.id} name={item.message} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** It began, or ended, after the last visit. */
const isNew = (o: Operation, since: number): boolean => !o.live && Date.parse(o.finishedAt ?? o.startedAt) > since;

function OperationList({ operations, since, known, selected, onPick }: { operations: readonly Operation[]; since: number | null; known: ReadonlySet<string>; selected: string | undefined; onPick: (unit: string) => void }) {
  if (operations.length === 0) return <p className="px-3 py-3 text-[13px] text-muted">Nothing was deployed yet, and no job ran today.</p>;
  // The line between what is new and what was there: only where there is some of each.
  const seenFrom = since === null ? -1 : operations.findIndex((o) => !o.live && !isNew(o, since));
  const divided = seenFrom > 0 && operations.slice(0, seenFrom).some((o) => !o.live);
  return (
    <ul className="divide-y" data-testid="operations">
      {operations.map((o, i) => {
        const name = (
          <>
            <span className="text-muted">{o.verb}</span>{" "}
            <span className="font-medium">
              {o.ref.project}/{o.ref.service}
            </span>
            {o.ref.env !== "production" && <span className="ml-2 text-xs text-muted">{o.ref.env}</span>}
          </>
        );
        return (
          <Fragment key={`${o.serverId}:${o.kind}:${o.id}`}>
            {divided && i === seenFrom && (
              <li className="bg-raised px-3 py-1 text-xs text-muted">
                Before your last visit, <RelativeTime at={since as number} />
              </li>
            )}
            <li data-menu={o.unit} data-live={o.live || undefined} className={cn(ROW, "max-sm:flex-wrap max-sm:gap-y-0.5 max-sm:py-2", o.unit === selected && "bg-accent-soft hover:bg-accent-soft")}>
              <StatusText view={o.view} className="w-36 shrink-0 max-sm:order-2 max-sm:ml-auto max-sm:w-auto" />
              {known.has(o.unit) ? (
                <button type="button" onClick={() => onPick(o.unit)} className={cn(PICK, "shrink-0 truncate max-sm:shrink")}>
                  {name}
                </button>
              ) : (
                <Link href={o.href} className={cn(PICK, "shrink-0 truncate max-sm:shrink")}>
                  {name}
                </Link>
              )}
              {o.version && !isStamp(o.version) && <span className="shrink-0 font-mono text-xs text-muted max-md:hidden">{o.version}</span>}
              <span className={cn("min-w-0 flex-1 truncate max-sm:order-3 max-sm:basis-full max-sm:text-xs", o.error ? "text-danger-text" : "text-muted")} title={o.error ?? o.title}>
                {o.error ?? o.title ?? (o.more ? `and ${o.more} more before it` : "")}
              </span>
              <span className="narrow shrink-0 text-xs text-faint max-lg:hidden">{[o.by && `by ${o.by}`, `on ${o.serverName}`].filter(Boolean).join(", ")}</span>
              {o.finishedAt && <span className="narrow w-14 shrink-0 text-right text-xs text-faint tabular max-xl:hidden">{duration(o.startedAt, o.finishedAt)}</span>}
              <RelativeTime at={o.startedAt} className="narrow w-20 shrink-0 text-right text-xs text-faint max-sm:hidden" />
              <Link href={o.href} className="relative z-10 shrink-0 rounded-sm text-xs font-medium text-accent-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent max-sm:order-2" aria-label={`Log of ${o.verb} ${o.ref.project}/${o.ref.service}`}>
                Log
              </Link>
            </li>
          </Fragment>
        );
      })}
    </ul>
  );
}
