"use client";

import { ArrowDownIcon, ClockIcon, CopyIcon, DownloadIcon, PauseIcon, PlayIcon, RotateCwIcon, SearchIcon, Trash2Icon, WrapTextIcon } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { StreamState, streamView, useEventStream, usePageVisible } from "@/components/kit/live";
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
/** How far from the bottom (px) still counts as "at the bottom". */
const BOTTOM_SLACK = 24;
const EVENTS = ["log", "end", "error"] as const;
const TERMINAL = ["end"] as const;

interface LogRow {
  id: number;
  time: string;
  stderr: boolean;
  text: string;
}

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

const plainText = (row: LogRow): string => `${row.time ? `${row.time} ` : ""}${row.stderr ? "[stderr] " : ""}${row.text}`;

const Row = memo(function Row({ row, pattern, wrap, timestamps }: { row: LogRow; pattern: RegExp | null; wrap: boolean; timestamps: boolean }) {
  const parts = pattern ? row.text.split(pattern) : [row.text];
  return (
    <div className={cn("flex gap-3 rounded-sm px-1 hover:bg-white/[0.04]", !wrap && "w-max min-w-full", row.stderr && "bg-[#f5b74f]/[0.06]")}>
      {timestamps && (
        <span className="shrink-0 text-[#6b7280] select-none" title={row.time}>
          {row.time ? row.time.slice(11, 23) : "\u00a0".repeat(12)}
        </span>
      )}
      <span className={cn(wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre", row.stderr ? "text-[#f5c46b]" : "text-[#d4d7de]")}>
        {row.stderr && <span className="sr-only">stderr: </span>}
        {parts.map((part, i) =>
          i % 2 === 1 ? (
            <mark key={i} className="rounded-[3px] bg-[#7c6cf2]/45 px-px text-white">
              {part}
            </mark>
          ) : (
            part
          ),
        )}
      </span>
    </div>
  );
});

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
 * what was already shown. `name` names the download.
 */
export function LiveLogs({ url, name }: { url: string; name: string }) {
  const [buffer, setBuffer] = useState<Buffer>(EMPTY);
  const [filter, setFilter] = useState("");
  const [follow, setFollow] = useState(true);
  const [wrap, setWrap] = useState(true);
  const [timestamps, setTimestamps] = useState(true);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(0);
  const [streamError, setStreamError] = useState<string | undefined>(undefined);

  const pending = useRef<LogRow[]>([]);
  const pendingDropped = useRef(0);
  const nextId = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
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
      const key = `${data.stream}|${data.line}`;
      const ms = Date.parse(data.time);
      if (!Number.isNaN(ms)) {
        if (replaying.current && lastMs.current !== null) {
          if (ms < lastMs.current || (ms === lastMs.current && lastKeys.current.has(key))) return;
          replaying.current = false;
        }
        if (ms !== lastMs.current) {
          lastMs.current = ms;
          lastKeys.current = new Set();
        }
        lastKeys.current.add(key);
      }
      pending.current.push({ id: nextId.current++, time: data.time, stderr: data.stream === "stderr", text: stripAnsi(data.line) });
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
  const pattern = useMemo(() => (needle ? new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "i") : null), [needle]);

  useEffect(() => {
    const el = panel.current;
    if (follow && el) el.scrollTop = el.scrollHeight;
  }, [shown.length, follow, wrap, timestamps]);

  function onScroll() {
    const el = panel.current;
    if (el) setFollow(el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK);
  }

  function jumpToLatest() {
    setFollow(true);
    const el = panel.current;
    if (el) el.scrollTop = el.scrollHeight;
  }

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

  async function copyAll() {
    try {
      await navigator.clipboard.writeText(shown.map(plainText).join("\n"));
      toast.success(`Copied ${shown.length} ${shown.length === 1 ? "line" : "lines"}`);
    } catch {
      toast.error("Could not copy: the browser refused clipboard access");
    }
  }

  function download() {
    const blob = new Blob([shown.map(plainText).join("\n"), "\n"], { type: "text/plain" });
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = `${name.replace(/[^\w.@-]+/g, "-")}-logs.txt`;
    link.click();
    URL.revokeObjectURL(href);
    toast.success(`Downloaded ${shown.length} ${shown.length === 1 ? "line" : "lines"} as ${link.download}`);
  }

  const view = streamView(status, reconnecting, visible);
  const lost = visible && !reconnecting && (status === "disconnected" || status === "ended");
  const empty = buffer.rows.length === 0;

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2.5">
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
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
        <div className="relative w-full sm:w-64">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
          <Input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter lines" aria-label="Filter log lines" className="h-8 pl-8 text-[13px]" />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Toggle on={follow} onClick={() => (follow ? setFollow(false) : jumpToLatest())} icon={<ArrowDownIcon />} label="Follow" />
          <Toggle on={wrap} onClick={() => setWrap((w) => !w)} icon={<WrapTextIcon />} label="Wrap" />
          <Toggle on={timestamps} onClick={() => setTimestamps((t) => !t)} icon={<ClockIcon />} label="Times" />
          <Toggle on={paused} onClick={() => setPaused((p) => !p)} icon={paused ? <PlayIcon /> : <PauseIcon />} label={paused ? "Resume" : "Pause"} />
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Tooltip content="Clear the viewer">
            <Button type="button" size="icon-xs" variant="ghost" onClick={clear} disabled={empty && held === 0} aria-label="Clear the viewer">
              <Trash2Icon />
            </Button>
          </Tooltip>
          <Tooltip content="Copy the shown lines">
            <Button type="button" size="icon-xs" variant="ghost" onClick={copyAll} disabled={shown.length === 0} aria-label="Copy the shown lines">
              <CopyIcon />
            </Button>
          </Tooltip>
          <Tooltip content="Download the shown lines">
            <Button type="button" size="icon-xs" variant="ghost" onClick={download} disabled={shown.length === 0} aria-label="Download the shown lines as a text file">
              <DownloadIcon />
            </Button>
          </Tooltip>
        </div>
      </div>
      {lost && streamError && (
        <p role="alert" className="border-t px-4 py-2 text-[13px] text-danger-text">
          The agent reported: {streamError}
        </p>
      )}
      <div className="relative">
        <div
          ref={panel}
          role="log"
          aria-live="off"
          aria-label={`Logs of ${name}`}
          tabIndex={0}
          onScroll={onScroll}
          className="h-[60vh] min-h-72 overflow-auto bg-[#0b0c10] px-3 py-3 font-mono text-[12px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
        >
          {buffer.dropped > 0 && (
            <p className="mb-2 border-b border-white/10 pb-2 text-[#8b90a0]">
              {buffer.dropped.toLocaleString()} older {buffer.dropped === 1 ? "line was" : "lines were"} dropped: the viewer keeps the latest {MAX_LINES.toLocaleString()}. Download the logs from the agent host for the full history.
            </p>
          )}
          {shown.length === 0 ? (
            <p className="px-1 text-[#8b90a0]">{!empty ? "No line matches the filter." : status === "connecting" || reconnecting ? "Waiting for logs…" : "This container has written no logs."}</p>
          ) : (
            shown.map((row) => <Row key={row.id} row={row} pattern={pattern} wrap={wrap} timestamps={timestamps} />)
          )}
        </div>
        {!follow && (
          <Button type="button" size="xs" variant="secondary" className="absolute right-4 bottom-4 shadow-pop" onClick={jumpToLatest}>
            <ArrowDownIcon />
            Jump to latest
          </Button>
        )}
      </div>
    </Card>
  );
}
