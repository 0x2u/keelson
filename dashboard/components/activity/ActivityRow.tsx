import { CloudOffIcon } from "lucide-react";
import { KIND_ICONS, KIND_LABEL } from "@/components/activity/kinds";
import { MayLink } from "@/components/kit/access";
import { ImageRef, VersionChip } from "@/components/kit/version";
import { StatusText } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { RelativeTime } from "@/components/ui/time";
import type { ActivityEvent, FeedUnanswered } from "@/lib/activity-core";
import { cantTell } from "@/lib/attention-core";
import { startedBy } from "@/lib/labels-core";
import { serverHref } from "@/lib/nav-core";
import { eventStatus, type Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const NODE: Record<Tone, string> = {
  success: "text-faint",
  muted: "text-faint",
  info: "text-info-text",
  warning: "text-warning-text",
  danger: "text-danger-text",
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
      <MayLink href={subject.href} className={cn(LINK, "font-semibold text-fg")}>
        {subject.label}
      </MayLink>
      {summary.slice(at + subject.label.length)}
    </>
  );
}

/**
 * One thing that happened, on a line: its kind as an icon, what it was, where, who and why, and when; its state
 * when it did not simply go well. The row opens it.
 */
export function ActivityRow({ event }: { event: ActivityEvent }) {
  const Icon = KIND_ICONS[event.kind];
  const view = eventStatus(event);
  // Nobody is behind what a push or a changed file started, nor behind what the dashboard says of itself.
  const by = event.actor === "github-webhook" || event.actor === "watch" || (event.actor === "dashboard" && !event.server) ? undefined : startedBy(undefined, event.actor);
  const plain = view.tone === "success" || view.tone === "muted";
  const state = plain ? <span className="sr-only">{view.label}</span> : <StatusText view={view} />;
  return (
    <li data-kind={event.kind} data-failed={event.failed || undefined} className="relative flex gap-3 px-4 py-2.5 transition-colors hover:bg-sunken">
      {event.href !== undefined && (
        <MayLink href={event.href} fallback={null} aria-label={`Open: ${event.summary}${event.server ? ` on ${event.server.name}` : ""}`} className="absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset" />
      )}
      <Icon className={cn("mt-0.5 size-4 shrink-0", NODE[event.failed ? "danger" : event.tone])} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-fg">
          <span className="sr-only">{KIND_LABEL[event.kind]}</span>
          <span className="min-w-0 break-words">
            <Summary event={event} />
          </span>
          {event.version !== undefined && (/[/:@]/.test(event.version) ? <ImageRef value={event.version} copy={false} className="max-w-72" /> : <VersionChip tag={event.version} />)}
          {event.title && <span className="min-w-0 truncate text-muted">{event.title}</span>}
        </p>
        <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
          {event.server ? (
            <MayLink href={serverHref(event.server.id)} className={cn(LINK, "text-muted hover:text-fg")}>
              {event.server.name}
            </MayLink>
          ) : (
            <span>Dashboard</span>
          )}
          {event.severity !== undefined && <span>· {event.severity}</span>}
          {event.trigger !== undefined && <span>· {event.trigger}</span>}
          {by !== undefined && <span>· by {by}</span>}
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
    <li data-unanswered={server.id} className="flex flex-wrap items-start gap-3 bg-warning-soft/40 px-4 py-3">
      <CloudOffIcon className="mt-0.5 size-4 shrink-0 text-warning-text" aria-hidden />
      <div className="min-w-0 flex-1 basis-64 text-[13px]">
        <p className="font-medium text-fg [overflow-wrap:anywhere]">{cantTell([{ name: server.name, error: server.reason }])}</p>
        <p className="mt-0.5 text-xs text-muted">Its deployments, runs and audit log are missing from this list until it answers.</p>
      </div>
      <MayLink href={serverHref(server.id)} fallback={null} className={buttonVariants({ size: "xs" })}>
        Open {server.name}
      </MayLink>
    </li>
  );
}
