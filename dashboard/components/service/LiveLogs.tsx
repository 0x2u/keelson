"use client";

import { ArrowDownIcon, ClockIcon, PauseIcon, PlayIcon, RotateCwIcon, SearchIcon, Trash2Icon, WrapTextIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useFollow } from "@/components/kit/follow";
import { StreamState, streamView, useEventStream, usePageVisible } from "@/components/kit/live";
import { LogActions, LogRowLine, highlight, type LogRow } from "@/components/service/log-lines";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { Tooltip } from "@/components/ui/overlay";
import type { LogLine } from "@/contract/types";
import { stripAnsi } from "@/lib/ansi-core";
import { cn } from "@/lib/utils";

/** Lines kept in memory: the oldest are dropped beyond this, and the viewer says so. */
const MAX_LINES = 5000;
const FLUSH_MS = 100;
const EVENTS = ["log", "end", "error"] as const;
const TERMINAL = ["end"] as const;

interface Buffer {
  rows: LogRow[];
  /** Lines discarded from the front to stay within MAX_LINES. */
  dropped: number;
}

const EMPTY: Buffer = { rows: [], dropped: 0 };

function isLogLine(data: unknown): data is LogLine {
  return typeof data === "object" && data !== null && "line" in data && "stream" in data && typeof data.line === "string";
}

function errorMessage(data: unknown): string | undefined {
  return typeof data === "object" && data !== null && "error" in data && typeof data.error === "string" ? data.error : undefined;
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
 * what was already shown. `name` names the download. `compact` is the panel of the console: one bar, and as high as there is room.
 */
export function LiveLogs({ url, name, compact = false }: { url: string; name: string; compact?: boolean }) {
  const [buffer, setBuffer] = useState<Buffer>(EMPTY);
  const [filter, setFilter] = useState("");
  const { panel, follow, setFollow, measure } = useFollow<HTMLDivElement>();
  const [wrap, setWrap] = useState(true);
  const [timestamps, setTimestamps] = useState(!compact);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(0);
  const [streamError, setStreamError] = useState<string | undefined>(undefined);

  const pending = useRef<LogRow[]>([]);
  const pendingDropped = useRef(0);
  const nextId = useRef(0);
  // After a reconnect the agent replays the tail: lines up to the newest one already shown are skipped.
  const lastMs = useRef<number | null>(null);
  const lastKeys = useRef<Set<string>>(new Set());
  const replaying = useRef(false);

  const visible = usePageVisible();
  const { status, reconnect, reconnecting } = useEventStream(
    url,
    EVENTS,
    (event, data) => {
      if (event === "error") {
        setStreamError(errorMessage(data));
        return;
      }
      if (event !== "log" || !isLogLine(data)) return;
      const key = `${data.replica ?? ""}|${data.stream}|${data.line}`;
      const ms = Date.parse(data.time);
      if (!Number.isNaN(ms)) {
        if (replaying.current && lastMs.current !== null) {
          if (ms < lastMs.current || (ms === lastMs.current && lastKeys.current.has(key))) return;
          replaying.current = false;
        }
        // Replicas write at the same time: a line may come after a newer one of another.
        if (lastMs.current === null || ms > lastMs.current) {
          lastMs.current = ms;
          lastKeys.current = new Set();
        }
        if (ms === lastMs.current) lastKeys.current.add(key);
      }
      pending.current.push({ id: nextId.current++, time: data.time, stderr: data.stream === "stderr", text: stripAnsi(data.line), ...(data.replica ? { replica: data.replica } : {}) });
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
    if (status === "disconnected" || !visible) replaying.current = true;
  }, [status, visible]);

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
        const over = Math.max(0, all.length - MAX_LINES);
        return { rows: over > 0 ? all.slice(over) : all, dropped: prev.dropped + batchDropped + over };
      });
    }, FLUSH_MS);
    return () => clearInterval(timer);
  }, [paused]);

  const needle = filter.trim();
  const shown = useMemo(() => {
    const lowered = needle.toLowerCase();
    return lowered ? buffer.rows.filter((r) => r.text.toLowerCase().includes(lowered)) : buffer.rows;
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
    lastMs.current = null;
    lastKeys.current = new Set();
    replaying.current = false;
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
          className={cn("overflow-auto bg-term px-3 py-3 font-mono text-[12px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset", compact ? "absolute inset-0" : "h-[60vh] min-h-72")}
        >
          {buffer.dropped > 0 && (
            <p className="mb-2 border-b border-term-line pb-2 text-term-faint">
              {buffer.dropped.toLocaleString()} older {buffer.dropped === 1 ? "line was" : "lines were"} dropped: the viewer keeps the latest {MAX_LINES.toLocaleString()}. Download the logs from the agent host for the full history.
            </p>
          )}
          {shown.length === 0 ? (
            <p className="px-1 text-term-faint">{!empty ? "No line matches the filter." : status === "connecting" || reconnecting ? "Waiting for logs…" : "This container has written no logs."}</p>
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
