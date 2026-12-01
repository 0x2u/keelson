"use client";

import { BellIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { FOCUS_RING } from "@/components/layout";
import { useInbox, type InboxState } from "@/components/shell/inbox";
import { StatusDot } from "@/components/status";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { NOTHING_NEW, OPEN_NOTIFICATIONS_EVENT, bellLabel, countText, groupInbox, relativeTime, type InboxEntry, type InboxSeverity } from "@/lib/inbox-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const TONE: Record<InboxSeverity, Tone> = { critical: "danger", warning: "warning", info: "info" };

/** The bell in the top bar: how many notifications are new, and the panel that lists them. */
export function NotificationsBell() {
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
    <Popover
      modal
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) inbox.reload();
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={bellLabel(unread)}
          data-testid="notifications-bell"
          className={cn("relative flex h-8 items-center gap-1 rounded-md px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground", FOCUS_RING)}
        >
          <BellIcon className="size-4" aria-hidden />
          {unread > 0 && (
            <span className="min-w-4 rounded-full bg-muted px-1 text-center text-[11px] leading-4 font-medium text-foreground tabular-nums" data-testid="notifications-count">
              {countText(unread)}
            </span>
          )}
          {view?.critical && <span aria-hidden className="absolute top-1 left-4 size-2 rounded-full bg-destructive ring-2 ring-background" data-testid="notifications-critical" />}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(380px,calc(100vw-1rem))] p-0" aria-label="Notifications" onOpenAutoFocus={(e) => e.preventDefault()}>
        {inbox.state ? <Panel state={inbox.state} inbox={inbox} close={() => setOpen(false)} /> : <p className="px-4 py-6 text-sm text-muted-foreground">Loading…</p>}
      </PopoverContent>
    </Popover>
  );
}

function Panel({ state, inbox, close }: { state: InboxState; inbox: ReturnType<typeof useInbox>; close: () => void }) {
  const { view } = state;
  const { fresh, earlier } = groupInbox(view.items);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const age = (at: number) => relativeTime(view.now - at + (now - state.receivedAt));

  return (
    <div className="flex max-h-[min(34rem,calc(100dvh-4.5rem))] flex-col">
      <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
        <h2 className="text-sm font-medium">Notifications</h2>
        <button type="button" onClick={inbox.markAllRead} disabled={view.unread === 0} className={cn("rounded-sm text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline disabled:pointer-events-none disabled:opacity-50", FOCUS_RING)}>
          Mark all as read
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {view.items.length === 0 && <p className="px-4 py-6 text-sm text-muted-foreground">{NOTHING_NEW}</p>}
        {view.items.length > 0 && fresh.length === 0 && <p className="px-4 pt-3 text-sm text-muted-foreground">{NOTHING_NEW}</p>}
        <Group heading="New" items={fresh} age={age} inbox={inbox} close={close} />
        <Group heading="Earlier" items={earlier} age={age} inbox={inbox} close={close} />
      </div>
      <div className="border-t px-4 py-2.5 text-sm">
        <Link href="/activity" onClick={close} className={cn("rounded-sm font-medium text-brand-text underline-offset-4 hover:underline", FOCUS_RING)}>
          All activity
        </Link>
      </div>
    </div>
  );
}

function Group({ heading, items, age, inbox, close }: { heading: string; items: InboxEntry[]; age: (at: number) => string; inbox: ReturnType<typeof useInbox>; close: () => void }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={heading}>
      <h3 className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground">{heading}</h3>
      <ul className="divide-y">
        {items.map((item) => (
          <Row key={item.id} item={item} age={age} inbox={inbox} close={close} />
        ))}
      </ul>
    </section>
  );
}

function Row({ item, age, inbox, close }: { item: InboxEntry; age: (at: number) => string; inbox: ReturnType<typeof useInbox>; close: () => void }) {
  const quiet = item.resolved || (!item.unread && !item.setup);
  const cause = item.resolved ? `Resolved${item.resolvedAt ? ` ${age(item.resolvedAt)}` : ""}${item.detail ? ` · ${item.detail}` : ""}` : item.detail;
  return (
    <li className="group relative">
      <Link
        href={item.href}
        onClick={() => {
          if (item.unread) inbox.markRead(item.id);
          close();
        }}
        className={cn("flex items-start gap-2.5 px-4 py-2.5 hover:bg-accent focus-visible:bg-accent", item.setup && "pr-10", FOCUS_RING)}
      >
        <StatusDot tone={item.resolved ? "muted" : TONE[item.severity]} className="mt-1.5" />
        <span className="min-w-0 flex-1">
          <span className={cn("block text-sm break-words", item.unread ? "font-medium" : quiet ? "text-muted-foreground" : "")}>
            {item.title}
            {item.unread && <span className="sr-only"> (new)</span>}
          </span>
          {cause && <span className="mt-0.5 line-clamp-2 block text-xs break-words text-muted-foreground">{cause}</span>}
        </span>
        {item.at !== null && <span className="shrink-0 pt-0.5 text-xs whitespace-nowrap text-muted-foreground">{age(item.at)}</span>}
      </Link>
      {item.setup && (
        <button
          type="button"
          aria-label={`Dismiss: ${item.title}`}
          onClick={() => inbox.dismiss(item.id)}
          className={cn("absolute top-2 right-2 flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-foreground", FOCUS_RING)}
        >
          <XIcon className="size-3.5" aria-hidden />
        </button>
      )}
    </li>
  );
}
