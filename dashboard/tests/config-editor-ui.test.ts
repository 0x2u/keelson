import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ConfigDocument } from "@/contract/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
vi.mock("@/app/project-config-actions", () => ({
  validateProjectConfigAction: async () => ({ ok: true, value: { issues: [] } }),
  saveProjectConfigAction: async () => ({ ok: false }),
  projectConfigVersionAction: async () => ({ ok: false, error: "x" }),
  restoreProjectConfigAction: async () => ({ ok: false }),
  deleteProjectAction: async () => ({ ok: false }),
}));
vi.mock("@/app/server-config-actions", () => ({
  validateServerConfigAction: async () => ({ ok: true, value: { issues: [] } }),
  saveServerConfigAction: async () => ({ ok: false }),
  serverConfigVersionAction: async () => ({ ok: false, error: "x" }),
  restoreServerConfigAction: async () => ({ ok: false }),
}));

const { TooltipProvider } = await import("@/components/ui/overlay");
const { Verdict } = await import("@/components/config/ConfigEditor");
const { ProjectConfigPanel, ServerConfigPanel } = await import("@/components/config/ConfigPanels");
const { ConfigVersions } = await import("@/components/config/ConfigVersions");
const { DiffView } = await import("@/components/config/DiffView");
const { HIDDEN, SecretValueInput, keyValueError } = await import("@/components/config/FormParts");
const { ProjectIssues } = await import("@/components/projects/ProjectIssues");

const h = createElement as unknown as (type: unknown, props: object | null) => ReactElement;
const html = (type: unknown, props: object) => renderToStaticMarkup(createElement(TooltipProvider, null, h(type, props)));
/** The disabled attribute of a button (not the `disabled:` utility classes). */
const disabledButton = (markup: string, label: string) => new RegExp(`<button[^>]* disabled=""[^>]*>(?:(?!</button>).)*${label}`).test(markup);

const issue = (severity: string, line = 2) => ({ severity, path: "p", message: "m", line });
const doc = (over: Partial<ConfigDocument> = {}): ConfigDocument => ({ content: "schema: 2\n", hash: "h", applied_hash: "h", modified_at: "2026-11-30T10:00:00Z", issues: [issue("error")], ...over });
const versions = [
  { id: 2, at: "2026-11-30T10:00:00Z", hash: "h", source: "api" as const },
  { id: 1, at: "2026-11-29T10:00:00Z", hash: "g", source: "restore" as const },
];

describe("the verdict line", () => {
  const text = (props: Parameters<typeof Verdict>[0]) => renderToStaticMarkup(createElement(Verdict, props));
  it("says in words what the agent found", () => {
    expect(text({ current: null })).toContain("Checking");
    expect(text({ current: { issues: [] } })).toContain("No problems found");
    expect(text({ current: { issues: [issue("error")] } })).toContain("1 error");
    expect(text({ current: { issues: [issue("warning")] } })).toContain("1 warning");
    expect(text({ current: { issues: [] }, failure: "down" })).toContain("Could not check: down");
  });
});

describe("the project's and the server's file", () => {
  const project = (over: object = {}) => html(ProjectConfigPanel, { serverId: "s", project: "shop", doc: doc(), versions, volumes: ["data"], canEdit: true, ...over });

  it("shows the loaded verdict and why it cannot be saved", () => {
    const markup = project();
    expect(markup).toContain("1 error");
    expect(markup).toContain("Fix the errors to save.");
    expect(disabledButton(markup, "Save")).toBe(true);
    expect(html(ServerConfigPanel, { serverId: "s", doc: doc(), versions, canEdit: true })).toContain("1 error");
  });

  it("offers nothing that writes to a reader of a read-only server", () => {
    const markup = project({ canEdit: false });
    expect(markup).not.toContain("Save");
    expect(markup).not.toContain("Restore</button>");
    expect(markup).toContain("The file can be read here");
    expect(markup).toMatch(/data-gate="read-only"[^>]*>(?:(?!<\/button>).)*Delete project/);
  });

  it("says when the file on disk is refused and the last good one keeps running", () => {
    expect(project({ doc: doc({ error: "line 3: bad key", applied_hash: "old" }) })).toContain("The file on disk is not in force");
  });

  it("says when the versions of the server's file could not be read", () => {
    expect(html(ServerConfigPanel, { serverId: "s", doc: doc(), versions: [], versionsError: "timeout", canEdit: true })).toContain("Could not load the versions");
  });
});

describe("the versions", () => {
  const rows = [
    { id: 2, at: "2026-11-30T10:00:00Z", source: "Dashboard or API", current: true },
    { id: 1, at: "2026-11-29T10:00:00Z", source: "Restore", current: false },
  ];
  const target = { read: async () => ({ ok: false, error: "x" }), restore: async () => ({ ok: false }), restoreEffect: "" };

  it("marks the one in force and offers to restore the others", () => {
    const markup = html(ConfigVersions, { target, versions: rows, currentContent: "", baseHash: "h", canEdit: true });
    expect(markup).toContain("In force");
    expect(markup).toContain("v1");
    expect(markup.match(/Restore<\/button>/g)).toHaveLength(1);
    expect(html(ConfigVersions, { target, versions: [], currentContent: "", baseHash: "h", canEdit: true })).toContain("No version is kept yet.");
  });
});

describe("the issues and the diff", () => {
  it("lists errors before warnings, with a jump to the line when the editor can take it", () => {
    const markup = renderToStaticMarkup(createElement(ProjectIssues, { issues: [issue("warning", 1), issue("error", 5)], onSelectLine: () => undefined }));
    expect(markup.indexOf("Error")).toBeLessThan(markup.indexOf("Warning"));
    expect(markup).toContain('aria-label="Go to line 5"');
    expect(renderToStaticMarkup(createElement(ProjectIssues, { issues: [issue("error", 0)] }))).not.toContain("line 0");
  });

  it("counts and names added and removed lines, and says when nothing changed", () => {
    const markup = renderToStaticMarkup(createElement(DiffView, { before: "a: 1\nb: 2\n", after: "a: 1\nb: 3\n" }));
    expect(markup).toContain("+1 added");
    expect(markup).toContain("Added: ");
    expect(markup).toContain("Removed: ");
    expect(renderToStaticMarkup(createElement(DiffView, { before: "x", after: "x", identical: "Same." }))).toContain("Same.");
  });
});

describe("write-only values", () => {
  it("never shows a stored secret: Set with Replace, the value is not in the page", () => {
    const markup = renderToStaticMarkup(createElement(SecretValueInput, { id: "v", label: "token", value: HIDDEN, onChange: () => undefined, stored: true }));
    expect(markup).toContain("Set");
    expect(markup).toContain('aria-label="Replace token"');
    expect(markup).not.toContain("<input");
    expect(renderToStaticMarkup(createElement(SecretValueInput, { id: "v", label: "token", value: "", onChange: () => undefined, stored: false }))).toContain('type="password"');
  });

  it("refuses a new key left hidden, a duplicate and a bad name", () => {
    const row = (key: string, value: string, stored = false) => ({ key, value, stored, removed: false });
    const NAME = /^[A-Z_]+$/;
    expect(keyValueError([row("A", HIDDEN)], "variable", NAME, "")).toBe("Enter a value for A.");
    expect(keyValueError([row("A", HIDDEN, true)], "variable", NAME, "")).toBeUndefined();
    expect(keyValueError([row("A", "1"), row("A", "2")], "variable", NAME, "")).toBe('"A" appears twice.');
    expect(keyValueError([row("a", "1")], "variable", NAME, "Hint.")).toContain("not a valid variable name");
  });
});
