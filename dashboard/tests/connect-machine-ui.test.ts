import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }) }));
vi.mock("@/app/connect-machine-actions", () => ({
  connectThisMachineAction: async () => ({ ok: false, error: "x" }),
  connectMachineProgressAction: async () => ({ payload: { available: true, status: null, requestedAt: null }, server: null }),
}));
vi.mock("@/app/relay-actions", () => ({
  connectAddressAction: async () => ({ local: false }),
  connectProgressAction: async () => ({ connected: false }),
  createConnectCodeAction: async () => ({ ok: false, error: "x" }),
  relayUpdateProgressAction: async () => ({ state: "waiting" }),
}));

const { UseThisMachine } = await import("@/components/servers/UseThisMachine");
const { ConnectServer } = await import("@/components/servers/ConnectServer");
const { TooltipProvider } = await import("@/components/ui/overlay");

/** `createElement` without the component prop types. */
const h = createElement as unknown as (type: unknown, props: object | null, ...children: unknown[]) => ReactElement;
const html = (el: ReactElement) => renderToStaticMarkup(createElement(TooltipProvider, null, el));
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the Use this machine card", () => {
  it("says in two sentences what the button does, before the click, and offers only the button", () => {
    const out = html(h(UseThisMachine, { resume: null }));
    expect(text(out)).toContain("Use this machine as a server");
    expect(text(out)).toContain("installs the Keelson agent on the machine that runs this dashboard, as a service");
    expect(text(out)).toContain("nothing is opened to the internet");
    expect(text(out)).toContain("Docker must be installed on this machine");
    expect(out).toContain('data-testid="use-this-machine-button"');
    expect(out).not.toContain("use-this-machine-progress");
  });

  it("follows a run that was going when the page opened, instead of offering the button again", () => {
    const out = html(h(UseThisMachine, { resume: { requestedAt: 1 } }));
    expect(out).toContain('data-testid="use-this-machine-progress"');
    expect(out).toContain('data-kind="waiting"');
    expect(text(out)).toContain("Waiting for the host to start");
    expect(out).not.toContain("use-this-machine-button");
  });

  it("is not offered again to an installation that has a server, on the first page", () => {
    expect(html(h(UseThisMachine, { resume: null, hasServer: true, onlyFirst: true }))).toBe("");
    expect(html(h(UseThisMachine, { resume: null, hasServer: false, onlyFirst: true }))).toContain("use-this-machine-button");
    // on Add server the operator asked for it: it stays
    expect(html(h(UseThisMachine, { resume: null, hasServer: true }))).toContain("use-this-machine-button");
    // a run that began on the card stays on screen after the server appeared (the page refreshes by itself)
    expect(html(h(UseThisMachine, { resume: { requestedAt: 1 }, hasServer: true, onlyFirst: true }))).toContain("use-this-machine-progress");
  });
});

describe("the Connect with one command card says when to use which", () => {
  it("points a server other than this machine to the command, and this machine to the button, when the button is offered", () => {
    const out = text(html(h(ConnectServer, { thisMachine: true })));
    expect(out).toContain("Connect with one command");
    expect(out).toContain("for that machine, use the button above");
  });

  it("keeps the command as the way for any server, this machine included, when the button is not offered", () => {
    const out = text(html(h(ConnectServer, {})));
    expect(out).toContain("Connect with one command");
    expect(out).toContain("including the machine that runs this dashboard");
    expect(out).not.toContain("button above");
  });
});
