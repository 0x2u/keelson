"use client";

import { ArrowDownIcon, ChevronRightIcon, DownloadIcon, TerminalIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { useFollow } from "@/components/kit/follow";
import { streamView, StreamState, useEventStream, usePageVisible } from "@/components/kit/live";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/code";
import type { Event, StepName } from "@/contract/types";
import { stripAnsi } from "@/lib/ansi-core";
import { mergeEvents, sectionsOf, type LogSection } from "@/lib/deployment-view-core";
import { cn } from "@/lib/utils";

const EVENTS = ["event", "end", "error"] as const;
const FLUSH_MS = 50;

const isEvent = (data: unknown): data is Event => typeof data === "object" && data !== null && "seq" in data && "message" in data && typeof data.message === "string";

/**
 * The log of a deployment, by step, live: the lines so far, then the new ones until it is over. A reconnection replays the
 * log from its start and the lines already held are dropped by their number. When the stream ends the page reads the
 * deployment again, so the steps and the status say how it ended.
 */
export function DeploymentLog({ serverId, id, live, failedStep, collapsed = false, steps }: { serverId: string; id: string; live: boolean; failedStep?: string; collapsed?: boolean; steps?: readonly StepName[] }) {
  const router = useRouter();
  const [events, setEvents] = useState<Event[]>([]);
  const [streamError, setStreamError] = useState<string | undefined>(undefined);
  const visible = usePageVisible();

  // Lines come in bursts (the whole log on opening, the output of a build): one render per burst, not one per line.
  const incoming = useRef<Event[]>([]);
  const timer = useRef<number | undefined>(undefined);
  function flush() {
    clearTimeout(timer.current);
    timer.current = undefined;
    const lines = incoming.current;
    incoming.current = [];
    if (lines.length > 0) setEvents((held) => mergeEvents(held, lines));
  }
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );

  const { status, reconnecting } = useEventStream(
    `/api/servers/${serverId}/deployments/${encodeURIComponent(id)}/events`,
    EVENTS,
    (event, data) => {
      if (event === "error") {
        setStreamError(typeof data === "object" && data !== null && "error" in data ? String(data.error) : "The log stream was interrupted.");
        return;
      }
      if (event === "end") {
        flush();
        if (live) router.refresh();
        return;
      }
      if (!isEvent(data)) return;
      incoming.current.push({ ...data, message: stripAnsi(data.message) });
      timer.current ??= window.setTimeout(flush, FLUSH_MS);
    },
    ["end"],
    { enabled: visible, autoReconnect: live },
  );

  // A job of a pipeline shows the lines of its own steps, and those the deployment wrote outside any step (its start, its end).
  const own = steps ? events.filter((e) => e.step === undefined || steps.includes(e.step)) : events;
  // A log that is over needs no word about its stream; one being written, or lost, does.
  const sayConnection = live || status === "disconnected" || reconnecting || !visible;
  return (
    <LogPanel
      sections={sectionsOf(own)}
      fileName={`deployment-${id}.log`}
      live={live}
      failedStep={failedStep}
      collapsed={collapsed}
      empty={status === "ended" ? "This deployment wrote no log." : "Waiting for the first line…"}
      error={streamError}
      stream={sayConnection && <StreamState view={streamView(status, reconnecting, visible)} subject="Log stream" />}
    />
  );
}

const Line = memo(function Line({ line }: { line: Event }) {
  return (
    <div className={cn("flex gap-4 whitespace-pre-wrap", line.level === "error" && "text-[#fda4a4]", line.level === "warn" && "text-[#fcd06a]")}>
      <span className="shrink-0 text-white/30 select-none tabular">{line.time.slice(11, 19)}</span>
      <span className="min-w-0 break-words">
        {line.level !== "info" && <span className="sr-only">{line.level}: </span>}
        {line.message}
      </span>
    </div>
  );
});

/**
 * Lines of a log in sections, as a terminal shows them: copied or downloaded whole, the newest section open, a failed step
 * open (`allOpen`: every section, for a log of a few lines). A log being written stays on its newest line until the reader
 * scrolls up, and offers the way back down. `stream` says how the lines arrive, when that matters.
 */
export function LogPanel({
  sections,
  fileName,
  live,
  failedStep,
  collapsed = false,
  allOpen = false,
  empty,
  error,
  stream,
}: {
  sections: readonly LogSection[];
  fileName: string;
  live: boolean;
  failedStep?: string;
  collapsed?: boolean;
  allOpen?: boolean;
  empty: string;
  error?: string;
  stream?: ReactNode;
}) {
  // Open: the last step's lines (the outcome line after them alone would hide them), the last section, and a failed step.
  const lastStep = sections.findLastIndex((s) => s.step !== undefined);
  const [shown, setShown] = useState(!collapsed);
  const lines = sections.flatMap((s) => s.lines);
  const hasLines = lines.length > 0;
  // A log seen being written keeps every section open, also once it is over: a step that starts, or the end, must not fold
  // the lines someone is reading.
  const [seenLive, setSeenLive] = useState(live);
  if (live && !seenLive) setSeenLive(true);
  const { panel, follow, setFollow, measure } = useFollow<HTMLDivElement>(seenLive);

  const text = lines.map((e) => `${e.time} ${e.level.toUpperCase().padEnd(5)} ${e.message}`).join("\n");
  const download = () => {
    const url = URL.createObjectURL(new Blob([`${text}\n`], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="overflow-hidden rounded-xl bg-[#0a0b10] text-[#d7dae3] shadow-[0_0_0_1px_var(--line-strong)] dark:bg-sunken">
      <div className="flex flex-wrap items-center gap-3 border-b border-white/[0.07] px-4 py-2.5">
        <TerminalIcon className="size-4 text-white/40" aria-hidden />
        <span className="text-[13px] font-medium text-white/90">Log</span>
        <span className="text-xs text-white/40 tabular">
          {lines.length} line{lines.length === 1 ? "" : "s"}
        </span>
        <span className="ml-auto flex items-center gap-1 [&_button]:text-white/60 [&_button:hover]:bg-white/10 [&_button:hover]:text-white [&_span[role=status]]:text-white/60">
          {shown && stream}
          {hasLines && (
            <>
              <CopyButton value={text} label="Copy the log" />
              <Button type="button" variant="ghost" size="icon-xs" onClick={download} aria-label="Download the log" title="Download the log">
                <DownloadIcon />
              </Button>
            </>
          )}
          {collapsed && (
            <Button type="button" variant="ghost" size="xs" aria-expanded={shown} onClick={() => setShown((v) => !v)}>
              {shown ? "Hide" : "Show"}
            </Button>
          )}
        </span>
      </div>
      {shown && error && <p className="border-b border-white/[0.07] px-4 py-2 text-xs text-[#fda4a4]">{error}</p>}
      {!shown ? null : sections.length === 0 ? (
        <p className="px-4 py-6 font-mono text-xs text-white/40">{empty}</p>
      ) : (
        <div className="relative">
          <div ref={panel} onScroll={measure} className="max-h-[36rem] divide-y divide-white/[0.05] overflow-y-auto">
            {sections.map((section, i) => (
              <details
                key={`${section.step ?? section.label}-${i}`}
                open={allOpen || seenLive || i === lastStep || i === sections.length - 1 || (failedStep !== undefined && section.step === failedStep) || undefined}
                onToggle={measure}
                className="group/section"
              >
                <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2 text-xs font-medium text-white/80 outline-none select-none hover:bg-white/[0.03] focus-visible:bg-white/[0.05] [&::-webkit-details-marker]:hidden">
                  <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-white/40 transition-transform group-open/section:rotate-90" />
                  {section.label}
                  <span className="font-normal text-white/35 tabular">{section.lines.length}</span>
                </summary>
                <pre className="overflow-x-auto px-4 pt-0.5 pb-3 font-mono text-[12px] leading-[1.7]">
                  {section.lines.map((l) => (
                    <Line key={l.seq} line={l} />
                  ))}
                </pre>
              </details>
            ))}
          </div>
          {live && !follow && (
            <Button type="button" size="xs" className="absolute right-4 bottom-3" onClick={() => setFollow(true)}>
              <ArrowDownIcon />
              Jump to latest
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
