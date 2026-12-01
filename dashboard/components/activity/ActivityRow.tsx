import Link from "next/link";
import { ImageRef, VersionChip } from "@/components/image-ref";
import { FOCUS_RING } from "@/components/layout";
import { RelativeTime } from "@/components/relative-time";
import { StatusBadge, StatusDot } from "@/components/status";
import { eventStatus } from "@/lib/status-core";
import type { ActivityEvent, FeedKind, FeedUnanswered } from "@/lib/activity-core";
import { cantTell } from "@/lib/attention-core";
import { serverHref } from "@/lib/nav-core";
import { cn } from "@/lib/utils";

const KIND_LABEL: Record<FeedKind, string> = {
  deployment: "Deployment",
  job: "Job",
  backup: "Backup",
  alert: "Alert",
  change: "Configuration change",
  security: "Security",
};

const linkClass = cn("rounded-sm underline-offset-4 hover:underline", FOCUS_RING);

/** "Deployed shop/web" with the service as a link: the subject is the part of the sentence that names a page. */
function Summary({ event }: { event: ActivityEvent }) {
  const { summary, subject } = event;
  const at = subject?.href ? summary.indexOf(subject.label) : -1;
  if (!subject?.href || at < 0) return <>{summary}</>;
  return (
    <>
      {summary.slice(0, at)}
      <Link href={subject.href} className={cn(linkClass, "font-medium")}>
        {subject.label}
      </Link>
      {summary.slice(at + subject.label.length)}
    </>
  );
}

/** One thing that happened: what it was on the first line, where, who and why below; its state, when and a link to it on the right. */
export function ActivityRow({ event }: { event: ActivityEvent }) {
  const label = KIND_LABEL[event.kind];
  return (
    <li data-kind={event.kind} data-failed={event.failed || undefined} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 px-4 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto_4.5rem_2.5rem]">
      <div className="min-w-0 space-y-0.5">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="sr-only">{label}</span>
          <span className="min-w-0 break-words">
            <Summary event={event} />
          </span>
          {event.version !== undefined &&
            (/[/:@]/.test(event.version) ? <ImageRef value={event.version} copy={false} className="max-w-72" /> : <VersionChip tag={event.version} />)}
        </p>
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-muted-foreground">
          {event.server ? (
            <Link href={serverHref(event.server.id)} className={linkClass}>
              {event.server.name}
            </Link>
          ) : (
            <span>Dashboard</span>
          )}
          {event.severity !== undefined && <span>· {event.severity}</span>}
          {event.trigger !== undefined && <span>· {event.trigger}</span>}
          {event.actor !== undefined && <span>· by {event.actor}</span>}
          {event.note !== undefined && (
            <span className={cn("max-w-full min-w-0 truncate", event.failed && event.tone !== "muted" ? "text-destructive-text" : undefined)} title={event.note}>
              · {event.note}
            </span>
          )}
        </p>
      </div>
      <StatusBadge view={eventStatus(event)} />
      <RelativeTime at={event.at} className="hidden text-right text-sm whitespace-nowrap text-muted-foreground sm:block" />
      <span className="hidden text-right text-sm sm:block">
        {event.href !== undefined && (
          <Link href={event.href} className={cn(linkClass, "font-medium")} aria-label={`Open: ${event.summary}${event.server ? ` on ${event.server.name}` : ""}`}>
            Open
          </Link>
        )}
      </span>
      <div className="col-span-2 flex items-center gap-4 text-sm sm:hidden">
        <RelativeTime at={event.at} className="whitespace-nowrap text-muted-foreground" />
        {event.href !== undefined && (
          <Link href={event.href} className={cn(linkClass, "font-medium")} aria-label={`Open: ${event.summary}${event.server ? ` on ${event.server.name}` : ""}`}>
            Open
          </Link>
        )}
      </div>
    </li>
  );
}

/** A server that did not answer: a row of its own, in its place at the top, rather than an absence. */
export function UnansweredRow({ server }: { server: FeedUnanswered }) {
  return (
    <li data-unanswered={server.id} className="flex flex-col gap-1 px-4 py-2.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
      <div className="flex min-w-0 items-baseline gap-2.5 text-sm">
        <StatusDot tone="warning" />
        <p className="min-w-0">
          {cantTell([{ name: server.name, error: server.reason }])}
          <span className="block text-muted-foreground">Its deployments, runs and audit log are missing from this list until it answers.</span>
        </p>
      </div>
      <Link href={serverHref(server.id)} className={cn(linkClass, "pl-[1.125rem] text-sm font-medium sm:pl-0")}>
        Open {server.name}
      </Link>
    </li>
  );
}
