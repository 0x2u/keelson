import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NotificationsOverview } from "@/components/notifications/NotificationsOverview";
import { SlotEditorForm } from "@/components/notifications/SlotEditor";
import { TestResults } from "@/components/notifications/TestNotificationsButton";
import { TooltipProvider } from "@/components/ui/overlay";
import { pickerData } from "@/lib/connections-core";
import { buildCard, projectSlot, serverSlot } from "@/lib/notifications-core";
import { readNotifications } from "@/lib/notifications-read";
import { CONNECTION_TYPES } from "./connection-types";
import { project, snapshot } from "./fixtures";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ refresh() {}, push() {} }), useSearchParams: () => new URLSearchParams() }));
// vi.mock is hoisted above the imports. The actions are "use server" modules that reach the session and the database; a static render never calls them.
vi.mock("@/app/connections-actions", () => ({ assignConnectionAction: async () => ({ ok: false }), createConnectionAction: async () => ({ ok: false }), updateConnectionAction: async () => ({ ok: false }), rotateConnectionAction: async () => ({ ok: false }), testConnectionAction: async () => ({ ok: false }) }));
vi.mock("@/app/notifications-actions", () => ({ setChannelsAction: async () => ({ ok: false }), setThresholdsAction: async () => ({ ok: false }), testNotificationsAction: async () => ({ ok: false }) }));

const html = (node: React.ReactNode): string => renderToStaticMarkup(createElement(TooltipProvider, null, node));
const stored = (type: string, name: string, assigned: string[]) => ({ type, name, scope: "agent" as const, fields: {}, secretNames: [], assigned, createdAt: 0, updatedAt: 0, lastTest: undefined });
const picker = pickerData([stored("telegram", "ops", ["s1"]), stored("webhook", "pager", [])] as never, CONNECTION_TYPES, "notifications", "s1");

describe("the slot editor", () => {
  it("shows a server's channels with the picker that adds one, and no events choice", () => {
    const out = html(createElement(SlotEditorForm, { slot: serverSlot("s1"), hash: "h1", channels: ["telegram/ops"], events: [], picker, onDone() {}, onCancel() {} }));
    expect(out).toContain('data-slot-kind="server"');
    expect(out).toContain("telegram/ops");
    expect(out).toContain("Add a channel");
    expect(out).not.toContain("Choose the events for this project");
  });

  it("says a project follows the server's channels when it has none, and offers its own events", () => {
    const out = html(createElement(SlotEditorForm, { slot: projectSlot("s1", "shop"), hash: "h1", channels: [], events: [], picker, onDone() {}, onCancel() {} }));
    expect(out).toContain('data-slot-kind="project"');
    expect(out).toContain("Uses the server&#x27;s channels.");
    expect(out).toContain("Choose the events for this project");
  });

  it("lists the events of a project that has chosen its own", () => {
    const out = html(createElement(SlotEditorForm, { slot: projectSlot("s1", "shop"), hash: "h1", channels: ["webhook/pager"], events: ["job.failed"], picker, onDone() {}, onCancel() {} }));
    expect(out).toContain("job.failed");
    expect(out).toContain("A job failed");
  });
});

describe("the page", () => {
  const config = (content: string) => {
    const r = readNotifications(content);
    if (!r.ok) throw new Error(r.error);
    return { ok: true as const, value: { hash: "h", block: r.value } };
  };

  it("shows each channel with its state, and the overrides of the projects", () => {
    const card = buildCard({
      snapshot: snapshot({ projects: [project({ name: "shop", notifications: { channels: ["webhook/pager"], events: [] } }), project({ name: "blog" })] }),
      config: config("notifications:\n  channels: [telegram/ops]\n"),
      history: [{ type: "deployment.failed", severity: "error", server: "vps-1", time: "2026-01-01T00:00:00Z", title: "shop/web failed", status: "partial", failed_channels: ["webhook/pager"] }] as never,
      picker,
    });
    const out = html(createElement(NotificationsOverview, { cards: [card] }));
    expect(out).toContain('data-channel="telegram/ops" data-state="absent"');
    expect(out).toContain("Not on this server");
    expect(out).toContain("Per-project overrides");
    expect(out).toContain('data-project="shop" data-overridden="true"');
    expect(out).toContain('data-project="blog" data-overridden="false"');
    expect(out).toContain("Uses the server&#x27;s channels.");
    expect(out).toContain("Override");
    expect(out).toContain("Send a test");
    expect(out).toContain("shop/web failed");
    expect(out).toContain("Partly delivered");
  });

  it("offers the recommended alerts a list chosen by hand leaves out, among those the agent can send", () => {
    const known = ["service.down", "disk.filling", "site.unreachable", "deployment.succeeded"];
    const page = (events: string, sendable: string[] | undefined) =>
      html(createElement(NotificationsOverview, { cards: [buildCard({ snapshot: snapshot(), config: config(`notifications:\n  channels: [telegram/ops]\n${events}`), ...(sendable ? { known: sendable } : {}), history: [], picker })] }));
    const out = page("  events: [service.down]\n", known);
    expect(out).toContain("2 recommended alerts are off");
    expect(out).toContain("Visitors cannot reach a site");
    expect(out).toContain("Turn them on");
    expect(page("  events: [service.down]\n", ["service.down", "disk.filling"])).toContain("1 recommended alert is off");
    expect(page("", known)).not.toContain("recommended alert");
    expect(page("  events: [service.down]\n", undefined)).not.toContain("recommended alert");
  });

  it("offers the library's connection for a channel the server does not hold", () => {
    const card = buildCard({ snapshot: snapshot({ connections: [] }), config: config("notifications:\n  channels: [telegram/ops, webhook/other]\n"), history: [], picker });
    const out = html(createElement(NotificationsOverview, { cards: [card] }));
    expect(out).toContain("Put on this server");
    expect(out).toContain("Not in the connection library");
  });

  it("says a server that does not answer cannot be changed", () => {
    const card = buildCard({ snapshot: snapshot({ reach: "down", error: "connection refused", info: undefined }), history: [], picker });
    const out = html(createElement(NotificationsOverview, { cards: [card] }));
    expect(out).toContain("This server does not answer");
    expect(out).toContain("connection refused");
    expect(out).not.toContain("Send a test");
    expect(out).not.toContain("Alert rules");
  });

  it("keeps a read-only server's controls in view, disabled with the reason", () => {
    const card = buildCard({ snapshot: snapshot({ info: { ...snapshot().info!, read_only: true } }), config: config("notifications:\n  channels: [telegram/ops]\n"), history: [], picker });
    const out = html(createElement(NotificationsOverview, { cards: [card] }));
    expect(out).toContain("Alert rules");
    expect(out).toContain('data-gate="read-only"');
    expect(out).not.toContain("Put on this server");
  });

  it("says so when no server is registered", () => {
    expect(html(createElement(NotificationsOverview, { cards: [] }))).toContain("No server yet");
  });
});

describe("the result of a test", () => {
  it("lists each channel", () => {
    const out = html(createElement(TestResults, { result: { channels: [{ channel: "telegram/ops", ok: true }, { channel: "webhook/pager", ok: false, reason: "refused" }] } }));
    expect(out).toContain("reached 1 of 2 channels");
    expect(out).toContain("telegram/ops: delivered");
    expect(out).toContain("webhook/pager: could not connect");
  });
});
