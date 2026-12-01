"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { dismissAction, markAllReadAction, markReadAction } from "@/app/inbox-actions";
import { useFleetStream } from "@/components/shell/fleet-stream";
import { toastsFor, type InboxEntry, type InboxView } from "@/lib/inbox-core";
import { Coalescer } from "@/lib/live-refresh-core";

/** The bell's content as the browser holds it, with the moment it arrived (the ages shown count from there). */
export interface InboxState {
  view: InboxView;
  receivedAt: number;
}

export interface Inbox {
  state: InboxState | null;
  /** Reads the list again now (the panel was opened). */
  reload: () => void;
  markAllRead: () => void;
  markRead: (id: string) => void;
  dismiss: (id: string) => void;
}

const read = (view: InboxView, ids: ReadonlySet<string>): InboxView => {
  const items = view.items.map((i) => (ids.has(i.id) ? { ...i, unread: false } : i));
  const unread = items.filter((i) => i.unread);
  return { ...view, items, unread: unread.length, critical: unread.some((i) => i.severity === "critical") };
};

/**
 * The notifications of the bell. It reads /api/inbox when the page opens, when the fleet stream opens again and, a moment
 * after the last one, whenever the stream says a server changed, so the bell is current without a reload. A new notable
 * item (a failed deployment, an approval, a service down) is one toast with a View action, never on the first load.
 */
export function useInbox(): Inbox {
  const router = useRouter();
  const [state, setState] = useState<InboxState | null>(null);
  const previous = useRef<{ ids: Set<string>; now: number } | null>(null);
  const sequence = useRef(0);
  const coalescer = useRef<Coalescer | null>(null);
  const goTo = useRef(router.push);
  useEffect(() => {
    goTo.current = router.push;
  });

  const load = useCallback(async () => {
    const mine = ++sequence.current;
    try {
      const response = await fetch("/api/inbox", { cache: "no-store" });
      if (!response.ok || mine !== sequence.current) return;
      const view = (await response.json()) as InboxView;
      if (mine !== sequence.current) return;
      announce(toastsFor(previous.current, view), (href) => goTo.current(href));
      previous.current = { ids: new Set(view.items.map((i) => i.id)), now: view.now };
      setState({ view, receivedAt: Date.now() });
    } catch {
      // the stream says the connection is down: the bell keeps what it had
    }
  }, []);

  useEffect(() => {
    const c = new Coalescer(() => void load(), 300, 1500);
    coalescer.current = c;
    c.poke();
    return () => {
      c.cancel();
      coalescer.current = null;
    };
  }, [load]);

  useFleetStream(() => coalescer.current?.poke());

  const update = (ids: ReadonlySet<string>) => setState((s) => (s ? { ...s, view: read(s.view, ids) } : s));
  return {
    state,
    reload: () => void load(),
    markAllRead: () => {
      if (state) update(new Set(state.view.items.map((i) => i.id)));
      void markAllReadAction().then(load);
    },
    markRead: (id) => {
      update(new Set([id]));
      void markReadAction(id).then(load);
    },
    dismiss: (id) => {
      setState((s) => (s ? { ...s, view: { ...s.view, items: s.view.items.filter((i) => i.id !== id) } } : s));
      void dismissAction(id).then(load);
    },
  };
}

/** One toast for what just arrived: the newest item, and how many came with it (a failed deployment that took its service down is one event to the eye). */
function announce(items: InboxEntry[], go: (href: string) => void): void {
  const [item, ...more] = items;
  if (!item) return;
  const rest = more.length === 0 ? "" : `${item.detail ? " · " : ""}${more.length} more in Notifications`;
  const options = { id: item.id, description: `${item.detail ?? ""}${rest}` || undefined, action: { label: "View", onClick: () => go(item.href) } };
  if (item.severity === "critical") toast.error(item.title, options);
  else toast.warning(item.title, options);
}
