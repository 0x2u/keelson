import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { updateSteps } from "@/lib/release-check-core";
import type { ReleaseCheck } from "@/lib/release-check-core";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }) }));
vi.mock("@/app/agent-update-actions", () => ({ startAgentUpdateAction: async () => ({ ok: false, error: "x", code: "refused" }), agentUpdateProgressAction: async () => ({ ok: false }) }));
vi.mock("@/app/update-actions", () => ({ requestUpdateAction: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/app/release-actions", () => ({ checkReleaseAction: async () => ({}) }));

const { AgentUpdatePanel } = await import("@/components/servers/AgentUpdatePanel");
const { UpdateAllServers } = await import("@/components/servers/UpdateAllServers");
const { ReleaseSummary } = await import("@/components/settings/ReleaseSummary");
const { TooltipProvider } = await import("@/components/ui/overlay");

/** `createElement` without the component prop types. */
const h = createElement as unknown as (type: unknown, props: object | null, ...children: unknown[]) => ReactElement;
const html = (el: ReactElement) => renderToStaticMarkup(createElement(TooltipProvider, null, el));
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the server's Update page panel", () => {
  const props = { serverId: "s1", serverName: "server-a", running: "v0.7.0", target: "v0.7.1", resume: null, legacy: h("div", { "data-testid": "legacy" }, "the SSH wizard") };

  it("offers the update as the primary action, and keeps the long way one click away", () => {
    const out = html(h(AgentUpdatePanel, { ...props, mode: "update" }));
    expect(out).toContain('data-testid="agent-update-button"');
    expect(text(out)).toContain("Update to v0.7.1");
    expect(text(out)).toContain("Running containers and the proxy are not touched");
    expect(out).toMatch(/<details[^>]*data-testid="agent-update-other-way"[\s\S]*the SSH wizard/);
  });

  it("shows only the long way when the server cannot update itself", () => {
    const out = html(h(AgentUpdatePanel, { ...props, mode: "none" }));
    expect(out).toContain("the SSH wizard");
    expect(out).not.toContain("agent-update-button");
  });

  it("says the agent is up to date, without a button", () => {
    const out = text(html(h(AgentUpdatePanel, { ...props, running: "v0.7.1", mode: "current" })));
    expect(out).toContain("Up to date");
    expect(out).toContain("v0.7.1");
    expect(out).not.toContain("Update to");
  });

  it("follows a run that was going when the page opened, instead of offering the button again", () => {
    const out = html(h(AgentUpdatePanel, { ...props, mode: "none", resume: { target: "v0.7.1", requestedAt: 1, baseline: null } }));
    expect(out).toContain('data-testid="agent-update-progress"');
    expect(out).toContain("Waiting for the server to start the update");
    expect(out).not.toContain("the SSH wizard");
    expect(out).not.toContain("agent-update-button");
  });
});

describe("the Servers page's Update all", () => {
  const plan = {
    oneClick: [
      { id: "a", name: "server-a", version: "v0.7.0" },
      { id: "b", name: "server-b", version: "v0.7.0" },
    ],
    legacy: [{ id: "c", name: "server-c", reason: "updater-missing" as const }],
  };

  it("counts the servers it will update and lists the ones that need the long way, with a link to their page", () => {
    const out = html(h(UpdateAllServers, { plan, target: "v0.7.1" }));
    expect(text(out)).toContain("2 servers are behind v0.7.1");
    expect(text(out)).toContain("Update 2 servers");
    expect(out).toContain('href="/servers/c/update"');
    expect(text(out)).toContain("sets up one-click updates");
  });

  it("says one server in the singular, and shows nothing when nothing is behind", () => {
    expect(text(html(h(UpdateAllServers, { plan: { oneClick: [plan.oneClick[0]], legacy: [] }, target: "v0.7.1" })))).toContain("1 server is behind v0.7.1");
    expect(html(h(UpdateAllServers, { plan: { oneClick: [], legacy: [] }, target: "v0.7.1" }))).not.toContain("update-all");
  });

  it("offers no button when only servers that need the long way are behind", () => {
    const out = html(h(UpdateAllServers, { plan: { oneClick: [], legacy: plan.legacy }, target: "v0.7.1" }));
    expect(out).not.toContain("update-all-button");
    expect(out).toContain('href="/servers/c/update"');
  });
});

describe("the steps of updating, in Settings, About", () => {
  const check: ReleaseCheck = {
    enabled: true,
    status: "newer",
    latest: { tag: "v0.8.0", url: "https://github.com/0x2u/keelson/releases/tag/v0.8.0", publishedAt: null, notes: "" },
    failed: false,
    checkedAt: 1,
  };

  it("drops the manual back-up when the dashboard updates itself, and ends on Servers", () => {
    const steps = updateSteps(true);
    expect(steps.map((s) => s.id)).toEqual(["dashboard", "agents"]);
    expect(steps[0].text).toContain("The database is copied first");
    expect(steps[1].text).toContain("Servers, Update");
    expect(steps[1].link).toEqual({ label: "Open Servers", href: "/servers" });
  });

  it("keeps the back-up, the command and the way to the agents when the updater is not installed", () => {
    const steps = updateSteps(false);
    expect(steps.map((s) => s.id)).toEqual(["backup", "dashboard", "agents"]);
    expect(steps[0].link?.href).toBe("/settings/backup");
    expect(steps[2].text).toContain("which set it up");
  });

  it("shows the button and no command when the dashboard updates in one click", () => {
    const out = html(h(ReleaseSummary, { check, oneClick: true }));
    expect(out).toContain('data-mode="one-click"');
    expect(out).toContain('data-testid="update-button"');
    expect(out).not.toContain("Back up the dashboard");
    expect(out).not.toContain("install.sh");
    expect(text(out)).toContain("Servers, Update");
    expect(out).toContain('href="/servers"');
  });

  it("shows the back-up and the command when it does not", () => {
    const out = html(h(ReleaseSummary, { check, oneClick: false }));
    expect(out).toContain('data-mode="manual"');
    expect(text(out)).toContain("Back up the dashboard");
    expect(out).toContain("install.sh | sudo sh -s -- --version v0.8.0");
    expect(out).not.toContain('data-testid="update-button"');
    expect(out).toContain('href="/servers"');
  });
});
