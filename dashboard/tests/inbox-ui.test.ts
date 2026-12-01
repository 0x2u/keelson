import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Inbox } from "@/components/shell/inbox";
import type { FleetConnection } from "@/components/shell/fleet-stream";
import type { InboxView } from "@/lib/inbox-core";

let inbox: Inbox = { state: null, reload() {}, markAllRead() {}, markRead() {}, dismiss() {} };
let connection: FleetConnection = "live";
vi.mock("@/components/shell/inbox", () => ({ useInbox: () => inbox }));
vi.mock("@/components/shell/fleet-stream", () => ({ useFleetConnection: () => connection, useFleetStream: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));

const { NotificationsBell } = await import("@/components/shell/notifications-bell");
const { LiveIndicator } = await import("@/components/shell/live-indicator");
const { LiveRefresh } = await import("@/components/LiveRefresh");
const { TooltipProvider } = await import("@/components/ui/tooltip");

const view = (over: Partial<InboxView> = {}): InboxView => ({ items: [], unread: 0, critical: false, now: 0, ...over });
const bell = (v: InboxView) => {
  inbox = { ...inbox, state: { view: v, receivedAt: 0 } };
  return renderToStaticMarkup(createElement(NotificationsBell));
};

beforeEach(() => {
  inbox = { state: null, reload() {}, markAllRead() {}, markRead() {}, dismiss() {} };
  connection = "live";
});

describe("the bell", () => {
  it("is a labelled button with no count when nothing is new", () => {
    const html = bell(view());
    expect(html).toContain('aria-label="Notifications"');
    expect(html).not.toContain("notifications-count");
    expect(html).not.toContain("notifications-critical");
  });

  it("says how many are new, in its label and in a small count", () => {
    const html = bell(view({ unread: 3 }));
    expect(html).toContain('aria-label="Notifications, 3 unread"');
    expect(html).toMatch(/data-testid="notifications-count"[^>]*>3</);
    expect(html).not.toContain("notifications-critical");
  });

  it("shows a red dot only when an unread notification is critical", () => {
    expect(bell(view({ unread: 1, critical: true }))).toContain("notifications-critical");
  });
});

describe("the live indicator", () => {
  const indicator = () => renderToStaticMarkup(createElement(TooltipProvider, null, createElement(LiveIndicator)));

  it("says Live while the stream is up and keeps the word for the screen reader", () => {
    const html = indicator();
    expect(html).toContain('data-state="live"');
    expect(html).toContain("Live");
  });

  it("says it is reconnecting, and is stale when the stream is down", () => {
    connection = "connecting";
    expect(indicator()).toContain("Connecting…");
    connection = "down";
    expect(indicator()).toContain('data-state="stale"');
  });
});

describe("the page refresher", () => {
  it("draws nothing", () => {
    expect(renderToStaticMarkup(createElement(LiveRefresh, { generatedAt: 1 }))).toBe("");
  });
});
