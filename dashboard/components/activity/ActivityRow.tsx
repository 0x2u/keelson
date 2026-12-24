import { CloudOffIcon } from "lucide-react";
import Link from "next/link";
import { KIND_ICONS, KIND_LABEL } from "@/components/activity/kinds";
import { ImageRef, VersionChip } from "@/components/kit/version";
import { StatusText } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RelativeTime } from "@/components/ui/time";
import type { ActivityEvent, FeedUnanswered } from "@/lib/activity-core";
import { cantTell } from "@/lib/attention-core";
import { serverHref } from "@/lib/nav-core";
import { eventStatus, type Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const NODE: Record<Tone, string> = {
  success: "bg-raised text-muted",
  muted: "bg-raised text-muted",
  info: "bg-info-soft text-info-text",
  warning: "bg-warning-soft text-warning-text",
  danger: "bg-danger-soft text-danger-text",
};

const LINK = "relative z-10 rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent underline-offset-4";

/** "Deployed shop/web" with the service as a link: the subject is the part of the sentence that names a page. */
function Summary({ event }: { event: ActivityEvent }) {
  const { summary, subject } = event;
  const at = subject?.href ? summary.indexOf(subject.label) : -1;
  if (!subject?.href || at < 0) return <>{summary}</>;
  return (
    <>
      {summary.slice(0, at)}
      <Link href={subject.href} className={cn(LINK, "font-semibold text-fg")}>
        {subject.label}
      </Link>
      {summary.slice(at + subject.label.length)}
    </>
  );
}

/**
 * One thing that happened, as a step of the timeline: its kind as an icon, what it was, where, who and why, and when; its state
 * when it did not simply go well. The row opens it.
 */
export function ActivityRow({ event }: { event: ActivityEvent }) {
  const Icon = KIND_ICONS[event.kind];
  const view = eventStatus(event);
  const plain = view.tone === "success" || view.tone === "muted";
  const state = plain ? <span className="sr-only">{view.label}</span> : <StatusText view={view} />;
  return (
    <li data-kind={event.kind} data-failed={event.failed || undefined} className="group/row relative flex gap-3 py-3 pr-5 pl-4 transition-colors hover:bg-raised/40 sm:pl-5">
      {event.href !== undefined && (
        <Link href={event.href} aria-label={`Open: ${event.summary}${event.server ? ` on ${event.server.name}` : ""}`} className="absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset" />
      )}
      <span aria-hidden className="absolute top-0 bottom-0 left-[29px] w-px bg-line group-first/row:top-6 group-last/row:bottom-auto group-last/row:h-6 sm:left-[33px]" />
      <span className={cn("relative z-[1] mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full shadow-[0_0_0_4px_var(--surface),inset_0_0_0_1px_var(--line)]", NODE[event.failed ? "danger" : event.tone])}>
        <Icon className="size-3.5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-fg">
          <span className="sr-only">{KIND_LABEL[event.kind]}</span>
          <span className="min-w-0 break-words">
            <Summary event={event} />
          </span>
          {event.version !== undefined && (/[/:@]/.test(event.version) ? <ImageRef value={event.version} copy={false} className="max-w-72" /> : <VersionChip tag={event.version} />)}
        </p>
        <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
          {event.server ? (
            <Link href={serverHref(event.server.id)} className={cn(LINK, "text-muted hover:text-fg")}>
              {event.server.name}
            </Link>
          ) : (
            <span>Dashboard</span>
          )}
          {event.severity !== undefined && <span>· {event.severity}</span>}
          {event.trigger !== undefined && <span>· {event.trigger}</span>}
          {event.actor !== undefined && <span>· by {event.actor}</span>}
          {event.note !== undefined && (
            <span className={cn("max-w-full min-w-0 truncate", event.failed && event.tone !== "muted" ? "text-danger-text" : undefined)} title={event.note}>
              · {event.note}
            </span>
          )}
        </p>
        <div className="mt-1.5 flex items-center gap-3 sm:hidden">
          {state}
          <RelativeTime at={event.at} className="text-xs whitespace-nowrap text-faint" />
        </div>
      </div>
      <div className="hidden shrink-0 items-start gap-4 sm:flex">
        {state}
        <RelativeTime at={event.at} className="w-16 pt-px text-right text-xs whitespace-nowrap text-faint tabular" />
      </div>
    </li>
  );
}

/** A server that did not answer: a row of its own, at the top, rather than an absence. */
export function UnansweredRow({ server }: { server: FeedUnanswered }) {
  return (
    <li data-unanswered={server.id} className="flex flex-wrap items-start gap-3 bg-warning-soft/40 px-5 py-3">
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-warning-soft text-warning-text">
        <CloudOffIcon className="size-3.5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1 basis-64 text-[13px]">
        <p className="font-medium text-fg [overflow-wrap:anywhere]">{cantTell([{ name: server.name, error: server.reason }])}</p>
        <p className="mt-0.5 text-xs text-muted">Its deployments, runs and audit log are missing from this list until it answers.</p>
      </div>
      <Button asChild size="xs">
        <Link href={serverHref(server.id)}>Open {server.name}</Link>
      </Button>
    </li>
  );
}
