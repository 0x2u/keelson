"use client";

import { ArrowDownIcon, ClockIcon, PauseIcon, PlayIcon, RotateCwIcon, SearchIcon, Trash2Icon, WrapTextIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useFollow } from "@/components/kit/follow";
import { StreamState, streamView, useEventStream, usePageVisible } from "@/components/kit/live";
import { LogActions, LogRowLine, highlight, type LogRow } from "@/components/service/log-lines";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Segmented } from "@/components/ui/form";
import { Tooltip } from "@/components/ui/overlay";
import type { LogShow } from "@/contract/types";
import { stripAnsi } from "@/lib/ansi-core";
import { SeenLines, type SourcedLine } from "@/lib/log-lines-core";
import { LOG_SHOWS, failedVisit, parseLogShow, shownIn, withShow } from "@/lib/log-show-core";
import { cn } from "@/lib/utils";

/** Lines kept in memory: the oldest are dropped beyond this, and the viewer says so. */
const MAX_LINES = 5000;
const FLUSH_MS = 100;
const EVENTS = ["show", "log", "end", "error"] as const;
const TERMINAL = ["end"] as const;

interface Buffer {
  rows: LogRow[];
  /** Lines discarded from the front to stay within MAX_LINES. */
  dropped: number;
}

const EMPTY: Buffer = { rows: [], dropped: 0 };

function isLogLine(data: unknown): data is SourcedLine {
  return typeof data === "object" && data !== null && "line" in data && "stream" in data && typeof data.line === "string";
}

function errorMessage(data: unknown): string | undefined {
  return typeof data === "object" && data !== null && "error" in data && typeof data.error === "string" ? data.error : undefined;
}

/** Why the visits are not in the log, as the `show` event says it. */
function whyMissing(data: unknown): string | undefined {
  return typeof data === "object" && data !== null && "why" in data && typeof data.why === "string" ? data.why : undefined;
}

const TOO_OLD = "this server's agent is too old to show them. Update it from its page.";
/** An agent that knows the visits says so as soon as the log opens. */
const ANNOUNCED_MS = 3000;

const CHOSEN = "keelson:log-show";

function subscribeChoice(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHOSEN, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHOSEN, onChange);
  };
}

/** What the log of `name` shows, remembered by this browser. */
function useLogShow(name: string): [LogShow, (show: LogShow) => void] {
  const key = `keelson.logs.${name}`;
  const show = useSyncExternalStore(subscribeChoice, () => parseLogShow(window.localStorage.getItem(key)), () => "output" as const);
  return [
    show,
    (next) => {
      window.localStorage.setItem(key, next);
      window.dispatchEvent(new Event(CHOSEN));
    },
  ];
}

/** A toolbar toggle: pressed or not, the label hidden on narrow screens and kept for screen readers. */
function Toggle({ on, onClick, icon, label }: { on: boolean; onClick: () => void; icon: ReactNode; label: string }) {
  return (
    <Tooltip content={label}>
      <Button type="button" size="xs" variant={on ? "secondary" : "ghost"} aria-pressed={on} onClick={onClick}>
        {icon}
        <span className="max-sm:sr-only">{label}</span>
      </Button>
    </Tooltip>
  );
}

/**
 * The log of a container: the tail, then the new lines as they come, through the dashboard's stream proxy (`url`). A terminal
 * panel with a filter, follow, wrap, times and pause; the stream stops while the tab is hidden and resumes without repeating
 * what was already shown. `name` names the download. `compact` is a panel: one bar, and as high as there is room.
 * `merged` is the log of several services, each line under the name of its own. `visits` offers to show the requests the
 * proxy sent to the service, instead of what it writes or with it.
 */
export function LiveLogs({ url: address, name, compact = false, merged = false, visits = false }: { url: string; name: string; compact?: boolean; merged?: boolean; visits?: boolean }) {
  const [chosen, setChosen] = useLogShow(name);
  const show = visits ? chosen : "output";
  const url = withShow(address, show);
  const [buffer, setBuffer] = useState<Buffer>(EMPTY);
  const [filter, setFilter] = useState("");
  const { panel, follow, setFollow, measure } = useFollow<HTMLDivElement>();
  const [wrap, setWrap] = useState(true);
  const [timestamps, setTimestamps] = useState(!compact);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(0);
  const [streamError, setStreamError] = useState<string | undefined>(undefined);
  const [missing, setMissing] = useState<string | undefined>(undefined);
  // Another log is another start: nothing of the one before stays.
  const [of, setOf] = useState(url);
  if (of !== url) {
    setOf(url);
    setBuffer(EMPTY);
    setHeld(0);
    setStreamError(undefined);
    setMissing(undefined);
  }

  const pending = useRef<LogRow[]>([]);
  const pendingDropped = useRef(0);
  const nextId = useRef(0);
  // After a reconnect the tail comes again: the lines already shown are skipped, for each service of its own.
  const seen = useRef(new Map<string, SeenLines>());
  const announced = useRef(false);
  useEffect(
    () => () => {
      pending.current = [];
      pendingDropped.current = 0;
      seen.current = new Map();
      announced.current = false;
    },
    [url],
  );

  const visible = usePageVisible();
  const { status, reconnect, reconnecting } = useEventStream(
    url,
    EVENTS,
    (event, data) => {
      if (event === "error") {
        setStreamError(errorMessage(data));
        return;
      }
      if (event === "show") {
        announced.current = true;
        setMissing(whyMissing(data));
        return;
      }
      if (event !== "log" || !isLogLine(data)) return;
      if (!shownIn(show, data)) return;
      const source = data.source ?? "";
      let lines = seen.current.get(source);
      if (!lines) seen.current.set(source, (lines = new SeenLines()));
      if (!lines.add(data)) return;
      pending.current.push({ id: nextId.current++, time: data.time, stderr: data.stream === "stderr", text: stripAnsi(data.line), ...(data.stream === "visit" && show === "all" ? { visit: true } : {}), ...(failedVisit(data) ? { level: "error" as const } : {}), ...(data.replica ? { replica: data.replica } : {}), ...(data.source ? { source: data.source, ms: Date.parse(data.time) } : {}) });
      if (pending.current.length > MAX_LINES) {
        const excess = pending.current.length - MAX_LINES;
        pending.current.splice(0, excess);
        pendingDropped.current += excess;
      }
    },
    TERMINAL,
    { enabled: visible, autoReconnect: true },
  );

  useEffect(() => {
    if (show === "output" || merged || status !== "live") return;
    const timer = setTimeout(() => {
      if (!announced.current) setMissing(TOO_OLD);
    }, ANNOUNCED_MS);
    return () => clearTimeout(timer);
  }, [show, merged, status]);

  // Batch incoming lines: a chatty container must not cause a render per line.
  useEffect(() => {
    const timer = setInterval(() => {
      if (paused) {
        setHeld(pending.current.length);
        return;
      }
      if (pending.current.length === 0) return;
      const batch = pending.current;
      const batchDropped = pendingDropped.current;
      pending.current = [];
      pendingDropped.current = 0;
      setHeld(0);
      setBuffer((prev) => {
        const all = prev.rows.length === 0 ? batch : [...prev.rows, ...batch];
        // Several services: each sends its last lines when it opens, and they are read as one log.
        if (batch.some((r) => r.ms !== undefined)) all.sort((a, b) => (a.ms ?? 0) - (b.ms ?? 0));
        const over = Math.max(0, all.length - MAX_LINES);
        return { rows: over > 0 ? all.slice(over) : all, dropped: prev.dropped + batchDropped + over };
      });
    }, FLUSH_MS);
    return () => clearInterval(timer);
  }, [paused]);

  const needle = filter.trim();
  const shown = useMemo(() => {
    const lowered = needle.toLowerCase();
    return lowered ? buffer.rows.filter((r) => r.text.toLowerCase().includes(lowered) || r.source?.toLowerCase().includes(lowered)) : buffer.rows;
  }, [buffer.rows, needle]);
  const pattern = useMemo(() => highlight(needle), [needle]);

  function clear() {
    pending.current = [];
    pendingDropped.current = 0;
    setHeld(0);
    setBuffer(EMPTY);
  }

  function startOver() {
    clear();
    seen.current = new Map();
    setStreamError(undefined);
    setFollow(true);
    reconnect();
  }

  const view = streamView(status, reconnecting, visible);
  const lost = visible && !reconnecting && (status === "disconnected" || status === "ended");
  const empty = buffer.rows.length === 0;

  return (
    <Card className={cn("overflow-hidden", compact && "flex min-h-72 flex-1 flex-col rounded-none shadow-none")}>
      <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2.5", compact && "border-b-0 pt-2.5 pb-0")}>
        <StreamState view={view} subject={`Log of ${name}`} />
        {lost && (
          <Button type="button" size="xs" variant="secondary" onClick={startOver}>
            <RotateCwIcon />
            Reload
          </Button>
        )}
        {visits && <Segmented size="xs" value={show} onChange={setChosen} options={LOG_SHOWS} label={`What the log of ${name} shows`} />}
        <span className="tabular ml-auto text-xs text-faint">
          {needle ? `${shown.length} of ${buffer.rows.length}` : buffer.rows.length} {buffer.rows.length === 1 ? "line" : "lines"}
          {paused && held > 0 ? `, ${held} held` : ""}
        </span>
      </div>
      <div className={cn("flex items-center gap-2 px-4 py-2.5", compact ? "border-b py-2" : "flex-wrap")}>
        <div className={cn("relative", compact ? "min-w-0 flex-1" : "w-full sm:w-64")}>
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
          <Input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter lines" aria-label="Filter log lines" className="h-8 pl-8 text-[13px]" />
        </div>
        <div className={cn("flex items-center gap-1", compact ? "[&_button>span]:sr-only" : "flex-wrap")}>
          <Toggle on={follow} onClick={() => setFollow((f) => !f)} icon={<ArrowDownIcon />} label="Follow" />
          <Toggle on={wrap} onClick={() => setWrap((w) => !w)} icon={<WrapTextIcon />} label="Wrap" />
          <Toggle on={timestamps} onClick={() => setTimestamps((t) => !t)} icon={<ClockIcon />} label="Times" />
          <Toggle on={paused} onClick={() => setPaused((p) => !p)} icon={paused ? <PlayIcon /> : <PauseIcon />} label={paused ? "Resume" : "Pause"} />
        </div>
        <div className={cn("ml-auto flex items-center gap-1", compact && "hidden")}>
          <Tooltip content="Clear the viewer">
            <Button type="button" size="icon-xs" variant="ghost" onClick={clear} disabled={empty && held === 0} aria-label="Clear the viewer">
              <Trash2Icon />
            </Button>
          </Tooltip>
          <LogActions rows={shown} name={name} />
        </div>
      </div>
      {missing && (
        <p role="status" className="border-t px-4 py-2 text-[13px] text-warning-text">
          No visits here: {missing}
        </p>
      )}
      {lost && streamError && (
        <p role="alert" className="border-t px-4 py-2 text-[13px] text-danger-text">
          The agent reported: {streamError}
        </p>
      )}
      <div className={cn("relative", compact && "min-h-0 flex-1")}>
        <div
          ref={panel}
          role="log"
          aria-live="off"
          aria-label={`Logs of ${name}`}
          tabIndex={0}
          onScroll={measure}
          className={cn("overflow-auto bg-term px-3 py-3 font-mono text-[12px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset", compact ? "absolute inset-0" : "h-[60vh] min-h-72 ultra:h-[max(60vh,calc(100dvh-24rem))]")}
        >
          {buffer.dropped > 0 && (
            <p className="mb-2 border-b border-term-line pb-2 text-term-faint">
              {buffer.dropped.toLocaleString()} older {buffer.dropped === 1 ? "line was" : "lines were"} dropped: the viewer keeps the latest {MAX_LINES.toLocaleString()}. Download the logs from the agent host for the full history.
            </p>
          )}
          {shown.length === 0 ? (
            <p className="px-1 text-term-faint">{!empty ? "No line matches the filter." : status === "connecting" || reconnecting ? "Waiting for logs…" : show === "visits" ? "No visit yet." : merged ? "Nothing written yet." : visits && show === "output" ? "This container has written no logs. Choose Visits to see the requests it gets." : "This container has written no logs."}</p>
          ) : (
            shown.map((row) => <LogRowLine key={row.id} row={row} pattern={pattern} wrap={wrap} timestamps={timestamps} />)
          )}
        </div>
        {!follow && (
          <Button type="button" size="xs" variant="secondary" className="absolute right-4 bottom-4 shadow-pop" onClick={() => setFollow(true)}>
            <ArrowDownIcon />
            Jump to latest
          </Button>
        )}
      </div>
    </Card>
  );
}
