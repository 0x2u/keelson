"use client";

import { useRouter } from "next/navigation";
import { ArrowDownIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConnectionState, connectionView } from "@/components/ConnectionState";
import { useEventStream, usePageVisible } from "@/components/useEventStream";
import type { Event } from "@/contract/types";
import { sectionsOf, mergeEvents } from "@/lib/deployment-view-core";
import { cn } from "@/lib/utils";

const EVENTS = ["event", "end", "error"] as const;

const isEvent = (data: unknown): data is Event => typeof data === "object" && data !== null && "seq" in data && "message" in data && typeof (data as Event).message === "string";

/**
 * The log of a deployment, by step, live: the lines so far, then the new ones until the deployment is over. A reconnection
 * replays the log from its start and the lines already held are dropped by their number. When the stream ends the page reads
 * the deployment again, so the steps and the status say how it ended.
 */
export function DeploymentLog({ serverId, id, live, failedStep, collapsed = false }: { serverId: string; id: string; live: boolean; failedStep?: string; collapsed?: boolean }) {
  const router = useRouter();
  const [events, setEvents] = useState<Event[]>([]);
  const [streamError, setStreamError] = useState<string | undefined>(undefined);
  const buffer = useRef<Event[]>([]);
  const visible = usePageVisible();

  const { status, reconnecting } = useEventStream(
    `/api/servers/${serverId}/deployments/${encodeURIComponent(id)}/events`,
    EVENTS,
    (event, data) => {
      if (event === "error") {
        setStreamError(typeof data === "object" && data !== null && "error" in data ? String((data as { error: unknown }).error) : "The log stream was interrupted.");
        return;
      }
      if (event === "end") {
        if (live) router.refresh();
        return;
      }
      if (!isEvent(data)) return;
      buffer.current.push(data);
      setEvents((held) => mergeEvents(held, buffer.current.splice(0)));
    },
    ["end"],
    { enabled: visible, autoReconnect: live },
  );

  const sections = sectionsOf(events);
  const [shown, setShown] = useState(!collapsed);
  const lineCount = sections.reduce((n, section) => n + section.lines.length, 0);
  const end = useRef<HTMLDivElement>(null);
  const hasLines = sections.length > 0;
  const [below, setBelow] = useState(false);
  // "Jump to latest" shows only while the log is being written and its newest line is out of sight, below the viewport.
  useEffect(() => {
    const el = end.current;
    if (!el || !live) {
      setBelow(false);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setBelow(!entry.isIntersecting && entry.boundingClientRect.top > 0));
    observer.observe(el);
    return () => observer.disconnect();
  }, [live, hasLines]);

  const view = connectionView(status, reconnecting, visible);
  // A log that is over needs no word about its stream; one that is being written, or that was lost, does.
  const sayConnection = live || status === "disconnected" || reconnecting || !visible;

  return (
    <div className="space-y-3">
      {collapsed && (
        <Button type="button" variant="outline" size="sm" aria-expanded={shown} onClick={() => setShown((v) => !v)}>
          {shown ? "Hide log" : lineCount > 0 ? `Show log (${lineCount} line${lineCount === 1 ? "" : "s"})` : "Show log"}
        </Button>
      )}
      {shown && sayConnection && <ConnectionState view={view} subject="Log stream" />}
      {shown && streamError && <p className="text-sm text-destructive-text">{streamError}</p>}
      {!shown ? null : sections.length === 0 ? (
        <p className="text-sm text-muted-foreground">{status === "ended" ? "This deployment wrote no log." : "Waiting for the first line."}</p>
      ) : (
        <div className="relative">
          <div className="divide-y overflow-hidden rounded-lg border bg-muted/40">
            {sections.map((section, i) => (
              <details key={`${section.step ?? "none"}-${i}`} open={i === sections.length - 1 || (failedStep !== undefined && section.step === failedStep) || undefined} className="group/section">
                <summary className="flex cursor-pointer list-none items-baseline gap-2 px-3 py-2 text-sm font-medium outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset [&::-webkit-details-marker]:hidden">
                  <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground transition-transform group-open/section:rotate-90" />
                  {section.label}
                  <span className="text-xs font-normal text-muted-foreground tabular-nums">
                    {section.lines.length} line{section.lines.length === 1 ? "" : "s"}
                  </span>
                </summary>
                <pre className="overflow-x-auto px-3 pt-0.5 pb-3 font-mono text-xs leading-relaxed">
                  {section.lines.map((l) => (
                    <div key={l.seq} className={cn("flex gap-3 whitespace-pre-wrap", l.level === "error" && "text-destructive-text", l.level === "warn" && "text-warning-text")}>
                      <span className="shrink-0 text-muted-foreground select-none tabular-nums">{l.time.slice(11, 19)}</span>
                      <span className="min-w-0 break-words">
                        {l.level !== "info" && <span className="sr-only">{l.level}: </span>}
                        {l.message}
                      </span>
                    </div>
                  ))}
                </pre>
              </details>
            ))}
          </div>
          <div ref={end} aria-hidden className="h-px" />
          {live && below && (
            <div className="sticky bottom-4 h-0">
              <Button type="button" size="sm" variant="outline" className="absolute right-3 bottom-0 bg-background" onClick={() => end.current?.scrollIntoView({ behavior: "smooth", block: "end" })}>
                <ArrowDownIcon />
                Jump to latest
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
