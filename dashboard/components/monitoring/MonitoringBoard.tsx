"use client";

import { ArrowLeftIcon, ArrowRightIcon, GripVerticalIcon, Maximize2Icon, Minimize2Icon, PlusIcon, RotateCcwIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { saveMonitoringAction } from "@/app/monitoring-actions";
import { ActionError, useOpAction } from "@/components/kit/actions";
import { AddPanels } from "@/components/monitoring/AddPanels";
import { AutoRefresh } from "@/components/status/AutoRefresh";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, Skeleton } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page";
import { METRICS, isList, moved, resized, subjectOf, widgetKey, type Subject, type Widget } from "@/lib/monitoring-core";
import { cn } from "@/lib/utils";

const same = (a: readonly Widget[], b: readonly Widget[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The panels of the page and what arranges them. The server draws each panel (`panels`, by key) and this puts them in order;
 * every change is kept at once, so there is nothing to save. A panel just added shows a placeholder until the server drew it.
 */
export function MonitoringBoard({ board, custom, subjects, panels, ranges }: { board: Widget[]; /** The account changed the page. */ custom: boolean; subjects: Subject[]; panels: Record<string, ReactNode>; ranges: ReactNode }) {
  const op = useOpAction();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // What was arranged here, until the server says the same.
  const [local, setLocal] = useState<Widget[] | null>(null);
  if (local && same(local, board)) setLocal(null);
  const shown = local ?? board;

  function save(next: Widget[]) {
    setLocal(next);
    op.run(() => saveMonitoringAction(next));
  }

  /** Back to the page as it comes, which the server knows. */
  function reset() {
    op.run(
      () => saveMonitoringAction(null),
      () => setLocal(null),
    );
  }

  function drop(target: string) {
    const from = shown.findIndex((w) => widgetKey(w) === dragged);
    const to = shown.findIndex((w) => widgetKey(w) === target);
    setDragged(null);
    setOver(null);
    if (from >= 0 && to >= 0 && from !== to) save(moved(shown, from, to));
  }

  return (
    <>
      <PageHeader
        title="Monitoring"
        actions={
          editing ? (
            <>
              {custom && (
                <Button variant="ghost" onClick={reset} disabled={op.pending}>
                  <RotateCcwIcon />
                  Start over
                </Button>
              )}
              <Button onClick={() => setAdding(true)}>
                <PlusIcon />
                Add panels
              </Button>
              <Button variant="primary" onClick={() => setEditing(false)}>
                Done
              </Button>
            </>
          ) : (
            <>
              {ranges}
              {subjects.length > 0 && (
                <Button onClick={() => setEditing(true)}>
                  <SlidersHorizontalIcon />
                  Customize
                </Button>
              )}
            </>
          )
        }
      />
      {!editing && <AutoRefresh />}
      <ActionError error={op.error} className="mb-4 flex flex-wrap items-center gap-3" />
      {editing && <p className="mb-3 text-[13px] text-muted">Drag a panel to move it, or use its arrows. Changes are kept at once, and only you see them.</p>}
      {shown.length === 0 ? (
        <Card>
          {subjects.length === 0 ? (
            <EmptyState icon={<ICONS.monitoring />} title="Nothing to watch yet" description="The page fills itself once a server is connected." />
          ) : (
            <EmptyState
              icon={<ICONS.monitoring />}
              title="Nothing on this page"
              actions={
                <Button
                  onClick={() => {
                    setEditing(true);
                    setAdding(true);
                  }}
                >
                  <PlusIcon />
                  Add panels
                </Button>
              }
            />
          )}
        </Card>
      ) : (
        /* A wide screen shows more panels at once, not wider ones; a panel that has no room left on a line leaves its place to the next that fits. */
        <ul data-wide className="grid auto-rows-[minmax(12.5rem,auto)] gap-4 md:grid-cols-2 xl:grid-cols-3 wide:grid-flow-dense wide:grid-cols-4 ultra:grid-cols-5">
          {shown.map((w, i) => {
            const key = widgetKey(w);
            const subject = subjectOf(w, subjects);
            const tall = isList(w.metric);
            const name = `${subject?.label ?? w.service ?? "A server"}, ${METRICS[w.metric].label}`;
            return (
              <li
                key={key}
                draggable={editing}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", name);
                  setDragged(key);
                }}
                onDragOver={(e) => {
                  if (dragged === null) return;
                  e.preventDefault();
                  if (over !== key) setOver(key);
                }}
                onDrop={(e) => {
                  if (dragged === null) return;
                  e.preventDefault();
                  drop(key);
                }}
                onDragEnd={() => {
                  setDragged(null);
                  setOver(null);
                }}
                className={cn(
                  "flex min-w-0 flex-col rounded-xl",
                  tall && "row-span-2",
                  w.size && (w.size === 2 ? "md:col-span-2" : "md:col-span-2 xl:col-span-3"),
                  editing && "cursor-grab bg-raised p-1.5",
                  dragged === key && "opacity-45",
                  dragged !== null && dragged !== key && over === key && "ring-2 ring-accent",
                )}
              >
                {editing && (
                  <div role="group" aria-label={name} className="mb-1 flex items-center justify-between">
                    <GripVerticalIcon aria-hidden className="ml-1 size-4 text-faint" />
                    <div className="flex">
                      <Tool label={`Move ${name} back`} disabled={i === 0} onClick={() => save(moved(shown, i, i - 1))}>
                        <ArrowLeftIcon />
                      </Tool>
                      <Tool label={`Move ${name} on`} disabled={i === shown.length - 1} onClick={() => save(moved(shown, i, i + 1))}>
                        <ArrowRightIcon />
                      </Tool>
                      <Tool
                        className="max-md:hidden"
                        label={w.size === 3 ? `Make ${name} narrow` : `Make ${name} wider`}
                        onClick={() => save(shown.map((x) => (x === w ? resized(w) : x)))}
                      >
                        {w.size === 3 ? <Minimize2Icon /> : <Maximize2Icon />}
                      </Tool>
                      <Tool label={`Remove ${name}`} onClick={() => save(shown.filter((x) => x !== w))}>
                        <XIcon />
                      </Tool>
                    </div>
                  </div>
                )}
                {/* Links inside a panel would start a drag of their own. A list is as high as its place and scrolls inside. */}
                <div inert={editing} className="relative grid min-h-0 flex-1">
                  {tall ? <div className="absolute inset-0">{panels[key] ?? <Skeleton className="h-full w-full rounded-xl" />}</div> : (panels[key] ?? <Skeleton className="w-full rounded-xl" />)}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <AddPanels open={adding} onOpenChange={setAdding} subjects={subjects} board={shown} onAdd={(added) => save([...shown, ...added])} />
    </>
  );
}

function Tool({ label, ...props }: { label: string; className?: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return <Button variant="ghost" size="icon-xs" aria-label={label} title={label} {...props} />;
}
