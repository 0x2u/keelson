import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/overlay";
import type { ConnectionView } from "@/contract/types";
import { emptyDraft } from "@/lib/connection-form-core";
import { connectionRows, pickerData, withDashboardTypes, type ConnectionsPage, type StoredConnection } from "@/lib/connections-core";
import { expectedFingerprint } from "@/lib/fingerprint";
import { CONNECTION_TYPES, typeNamed } from "./connection-types";

// The actions are what the dialogs call when the operator acts: a render needs none of them.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/app/connections-actions", () => ({
  createConnectionAction: vi.fn(),
  updateConnectionAction: vi.fn(),
  rotateConnectionAction: vi.fn(),
  assignConnectionAction: vi.fn(),
  pushConnectionAction: vi.fn(),
  unassignConnectionAction: vi.fn(),
  deleteConnectionAction: vi.fn(),
  testConnectionAction: vi.fn(),
}));
vi.mock("@/app/github-connect-actions", () => ({ startGithubConnectAction: vi.fn(), refreshInstallationsAction: vi.fn() }));

const { ConnectionsList } = await import("@/components/connections/ConnectionsList");
const { ConnectionPicker } = await import("@/components/connections/ConnectionPicker");
const { ConnectionFields } = await import("@/components/connections/ConnectionFields");

const html = (node: ReactNode): string => renderToStaticMarkup(createElement(TooltipProvider, null, node));
const types = withDashboardTypes(CONNECTION_TYPES);

const stored = (over: Partial<StoredConnection> & Pick<StoredConnection, "type" | "name">): StoredConnection => ({
  id: `${over.type}-${over.name}`,
  scope: typeNamed(over.type)?.scope ?? "dashboard",
  fields: {},
  secretNames: [],
  assigned: [],
  createdAt: 1,
  updatedAt: 2,
  ...over,
});

const view = (over: Partial<ConnectionView> = {}): ConnectionView => ({ name: "telegram/ops", type: "telegram", defined: true, fields: { chat_id: "42" }, secrets_set: ["token"], missing: [], fingerprint: "x", used_by: [], ...over });

function page(rows: StoredConnection[], presences: Parameters<typeof connectionRows>[2] = () => [], foreign: ConnectionsPage["foreign"] = []): ConnectionsPage {
  return { types, rows: connectionRows(rows, types, presences), foreign, servers: [{ id: "s1", name: "vps-1", reachable: true }], github: { replacing: false, disabledReason: null } };
}

describe("the library of connections", () => {
  it("says there is none yet", () => {
    expect(html(createElement(ConnectionsList, { page: page([]) }))).toContain("No connections yet");
  });

  it("shows who uses a connection, its state on each server, its secrets and its last test, ordered by type", () => {
    const ops = stored({ type: "telegram", name: "ops", fields: { chat_id: "42" }, secretNames: ["token"], assigned: ["s1"], lastTest: { at: 5, ok: true } });
    const fingerprint = expectedFingerprint("deploy-secret", "telegram/ops", { token: "t" });
    const out = html(
      createElement(ConnectionsList, {
        page: page([ops, stored({ type: "github", name: "token", fields: { account: "octo" }, secretNames: ["token"] })], (c) =>
          c.type === "telegram" ? [{ id: "s1", name: "vps-1", reachable: true, view: view({ fingerprint, used_by: [{ project: "shop", service: "", env: "" }] }), expected: fingerprint }] : [],
        ),
      }),
    );
    expect(out).toContain('data-connection="telegram/ops"');
    expect(out).toContain("vps-1: up to date");
    expect(out).toContain("project shop");
    expect(out).toContain("Passed");
    expect(out).toContain("Used by the dashboard");
    expect(out.indexOf('data-connection="github/token"')).toBeLessThan(out.indexOf('data-connection="telegram/ops"'));
  });

  it("marks a server that holds other secrets than the dashboard pushed, and one that holds none", () => {
    const ops = stored({ type: "telegram", name: "ops", fields: { chat_id: "42" }, secretNames: ["token"], assigned: ["s1"] });
    const stale = html(createElement(ConnectionsList, { page: page([ops], () => [{ id: "s1", name: "vps-1", reachable: true, view: view({ fingerprint: "other" }), expected: "mine" }]) }));
    expect(stale).toContain("vps-1: out of date");
    const absent = html(createElement(ConnectionsList, { page: page([ops], () => [{ id: "s1", name: "vps-1", reachable: true, expected: "mine" }]) }));
    expect(absent).toContain("vps-1: absent");
  });

  it("names the required value a connection still lacks", () => {
    const out = html(createElement(ConnectionsList, { page: page([stored({ type: "telegram", name: "ops", fields: { chat_id: "42" }, assigned: [] })]) }));
    expect(out).toContain("Missing token");
  });

  it("warns that no types are known when no server answers, and offers no Add that cannot work", () => {
    const out = html(createElement(ConnectionsList, { page: { ...page([]), types: [] } }));
    expect(out).toContain("No connection types yet");
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>)[\s\S])*Add connection/);
  });

  it("lists what a server holds that the library does not know", () => {
    const out = html(createElement(ConnectionsList, { page: page([], () => [], [{ ref: "telegram/legacy", type: "telegram", servers: [{ id: "s1", name: "vps-1" }], usedBy: [] }]) }));
    expect(out).toContain("Only on servers");
    expect(out).toContain("legacy");
  });
});

describe("the form of a type, made from the registry", () => {
  const render = (type: string, held: string[] = []) => html(createElement(ConnectionFields, { type: types.find((t) => t.name === type)!, draft: emptyDraft(), onChange: () => {}, errors: {}, stored: held, idBase: "f" }));

  it("has a field per registry field, and a masked input for a secret", () => {
    const out = render("telegram");
    for (const label of ["Chat id", "Api url", "Token"]) expect(out).toContain(label);
    expect(out).toMatch(/<input[^>]*type="password"/);
  });

  it("asks for a PEM key in a text area, so its newlines survive", () => {
    const out = render("github");
    expect(out).toMatch(/<textarea[^>]*>/);
    expect(out).toContain("Private key");
    expect(out).toContain("Webhook secret");
  });

  it("shows a stored secret as set, never a field holding it", () => {
    const out = render("telegram", ["token"]);
    expect(out).toContain("Set");
    expect(out).toContain("Replace");
    expect(out).not.toMatch(/<input[^>]*type="password"/);
  });

  it("takes variables of its own for a free type", () => {
    expect(render("variables")).toContain("Add a variable");
  });
});

describe("the picker", () => {
  const library = [
    stored({ type: "telegram", name: "ops", fields: { chat_id: "42" }, secretNames: ["token"], assigned: ["s1"] }),
    stored({ type: "telegram", name: "other", fields: { chat_id: "1" }, secretNames: ["token"], assigned: [] }),
    stored({ type: "s3", name: "backups", fields: { bucket: "b", access_key_id: "k" }, secretNames: ["secret_access_key"], assigned: ["s1"] }),
  ];

  it("offers the connections of the types a slot accepts, and none of the others", () => {
    const data = pickerData(library, types, "notifications", "s1");
    expect(data.options.map((o) => o.ref)).toEqual(["telegram/ops", "telegram/other"]);
    expect(data.types.map((t) => t.name)).toEqual(expect.arrayContaining(["telegram", "webhook"]));
    expect(data.types.some((t) => t.name === "s3")).toBe(false);
  });

  it("marks a connection that is not on the server the file belongs to", () => {
    const data = pickerData(library, types, "notifications", "s1");
    expect(data.options.find((o) => o.ref === "telegram/ops")!.assigned).toBe(true);
    expect(data.options.find((o) => o.ref === "telegram/other")!.assigned).toBe(false);
  });

  it("renders with its label and the chosen connection", () => {
    const data = pickerData(library, types, "backup_destination", "s1");
    expect(data.options.map((o) => o.ref)).toEqual(["s3/backups"]);
    const out = html(createElement(ConnectionPicker, { id: "p", label: "Destination", data, value: "s3/backups", onChange: () => {}, addLabel: "Add a bucket" }));
    expect(out).toContain("Destination");
    expect(out).toMatch(/<label[^>]*for="p"/);
  });

  it("is disabled when asked", () => {
    const data = pickerData(library, types, "notifications");
    const out = html(createElement(ConnectionPicker, { id: "p", label: "Channel", data, value: null, onChange: () => {}, disabled: true }));
    expect(out).toMatch(/<button[^>]*id="p"[^>]*disabled=""|<button[^>]*disabled=""[^>]*id="p"/);
  });
});
