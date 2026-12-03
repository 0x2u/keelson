"use client";

import { BellIcon, CheckCheckIcon, CircleAlertIcon, CircleCheckIcon, InfoIcon, LightbulbIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useInbox, type Inbox, type InboxState } from "@/components/shell/use-inbox";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/overlay";
import { NOTHING_NEW, OPEN_NOTIFICATIONS_EVENT, bellLabel, countText, groupInbox, relativeTime, type InboxEntry } from "@/lib/inbox-core";
import { cn } from "@/lib/utils";

const ICON = {
  critical: { Icon: CircleAlertIcon, box: "text-danger-text" },
  warning: { Icon: TriangleAlertIcon, box: "text-warning-text" },
  info: { Icon: InfoIcon, box: "text-info-text" },
} as const;

/** The bell of the header and the panel it opens from the right: what is new, then what came before (seven days). */
export function Notifications() {
  const inbox = useInbox();
  const [open, setOpen] = useState(false);
  const view = inbox.state?.view;
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_NOTIFICATIONS_EVENT, show);
    return () => window.removeEventListener(OPEN_NOTIFICATIONS_EVENT, show);
  }, []);
  const unread = view?.unread ?? 0;
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) inbox.reload();
      }}
    >
      <SheetTrigger asChild>
        <button
          type="button"
          aria-label={bellLabel(unread)}
          data-testid="notifications-bell"
          className="relative flex size-8 items-center justify-center rounded-lg text-muted transition-colors outline-none hover:bg-raised hover:text-fg focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-raised aria-expanded:text-fg"
        >
          <BellIcon className="size-[17px]" aria-hidden />
          {unread > 0 && (
            <span
              data-testid="notifications-count"
              className={cn(
                "tabular absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold ring-2 ring-canvas",
                view?.critical ? "bg-danger text-white" : "bg-accent text-on-accent",
              )}
            >
              {countText(unread)}
            </span>
          )}
        </button>
      </SheetTrigger>
      <SheetContent
        title="Notifications"
        description="The last seven days: failures, approvals, outages and what to set up."
        actions={
          <Button variant="ghost" size="xs" onClick={inbox.markAllRead} disabled={unread === 0}>
            <CheckCheckIcon /> Mark all read
          </Button>
        }
      >
        {inbox.state ? <Panel state={inbox.state} inbox={inbox} close={() => setOpen(false)} /> : <div className="space-y-3 p-5">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-14 rounded-xl" />)}</div>}
      </SheetContent>
    </Sheet>
  );
}

function Panel({ state, inbox, close }: { state: InboxState; inbox: Inbox; close: () => void }) {
  const { view } = state;
  const { fresh, earlier } = groupInbox(view.items);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const age = (at: number) => relativeTime(view.now - at + (now - state.receivedAt));
  if (view.items.length === 0) return <EmptyState icon={<CircleCheckIcon />} title={NOTHING_NEW} description="Everything that needs you shows up here, and as a toast when it happens." />;
  return (
    <div className="flex min-h-full flex-col">
      <Group heading="New" items={fresh} age={age} inbox={inbox} close={close} empty={NOTHING_NEW} />
      <Group heading="Earlier" items={earlier} age={age} inbox={inbox} close={close} />
      <div className="mt-auto border-t px-5 py-3">
        <Link href="/activity" onClick={close} className="text-[13px] font-medium text-accent-text hover:underline">
          All activity
        </Link>
      </div>
    </div>
  );
}

function Group({ heading, items, age, inbox, close, empty }: { heading: string; items: InboxEntry[]; age: (at: number) => string; inbox: Inbox; close: () => void; empty?: string }) {
  if (items.length === 0 && !empty) return null;
  return (
    <section aria-label={heading} className="px-3 pt-4">
      <h3 className="px-2 pb-2 text-xs font-medium text-faint">{heading}</h3>
      {items.length === 0 ? (
        <p className="px-2 pb-2 text-[13px] text-muted">{empty}</p>
      ) : (
        <ul className="space-y-1">
          {items.map((item) => (
            <Row key={item.id} item={item} age={age} inbox={inbox} close={close} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Row({ item, age, inbox, close }: { item: InboxEntry; age: (at: number) => string; inbox: Inbox; close: () => void }) {
  const { Icon, box } = item.setup ? { Icon: LightbulbIcon, box: "text-accent-text" } : item.resolved ? { Icon: CircleCheckIcon, box: "text-success-text" } : ICON[item.severity];
  const cause = item.resolved ? `Resolved${item.resolvedAt ? ` ${age(item.resolvedAt)}` : ""}${item.detail ? ` · ${item.detail}` : ""}` : item.detail;
  return (
    <li className="group relative">
      <Link
        href={item.href}
        onClick={() => {
          if (item.unread) inbox.markRead(item.id);
          close();
        }}
        className={cn("flex items-start gap-3 rounded-md px-2 py-2.5 transition-colors outline-none hover:bg-raised focus-visible:bg-raised", item.setup && "pr-9")}
      >
        <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", box, (item.resolved || (!item.unread && !item.setup)) && "opacity-60")} />
        <span className="min-w-0 flex-1">
          <span className={cn("block text-[13px] leading-5 break-words", item.unread ? "font-semibold text-fg" : "text-muted")}>
            {item.title}
            {item.unread && <span className="sr-only"> (new)</span>}
          </span>
          {cause && <span className="mt-0.5 line-clamp-2 block text-xs break-words text-faint">{cause}</span>}
        </span>
        {item.at !== null && <span className="shrink-0 pt-0.5 text-[11px] whitespace-nowrap text-faint">{age(item.at)}</span>}
        {item.unread && <span aria-hidden className="absolute top-1/2 left-0 size-1.5 -translate-x-0.5 -translate-y-1/2 rounded-full bg-accent" />}
      </Link>
      {item.setup && (
        <button
          type="button"
          aria-label={`Dismiss: ${item.title}`}
          onClick={() => inbox.dismiss(item.id)}
          className="absolute top-2.5 right-2 flex size-6 items-center justify-center rounded-md text-faint opacity-0 transition-opacity group-hover:opacity-100 hover:bg-overlay hover:text-fg focus-visible:opacity-100"
        >
          <XIcon className="size-3.5" aria-hidden />
        </button>
      )}
    </li>
  );
}
