import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
vi.mock("@/app/project-config-actions", () => ({ validateProjectConfigAction: async () => ({ ok: true, value: { issues: [] } }), saveProjectConfigAction: async () => ({ ok: false }), projectConfigVersionAction: async () => ({ ok: false, error: "x" }), restoreProjectConfigAction: async () => ({ ok: false }) }));
vi.mock("@/app/server-config-actions", () => ({ validateServerConfigAction: async () => ({ ok: true, value: { issues: [] } }), saveServerConfigAction: async () => ({ ok: false }), serverConfigVersionAction: async () => ({ ok: false, error: "x" }), restoreServerConfigAction: async () => ({ ok: false }) }));

const { Verdict } = await import("@/components/config/ConfigEditor");
const { ProjectConfigEditor } = await import("@/components/projects/ProjectConfigEditor");
const { ServerConfigEditor } = await import("@/components/servers/config/ServerConfigEditor");
const { ConfigVersions } = await import("@/components/projects/ConfigVersions");

const issue = (severity: string) => ({ severity, path: "p", message: "m", line: 2 });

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

describe("the generic editor behind both files", () => {
  const common = { content: "schema: 2\n", hash: "h", modifiedAt: "2026-11-30T10:00:00Z", loadedIssues: [issue("error")], canEdit: true };
  it("renders the project's and the server's editor with the loaded verdict and issues", () => {
    const project = renderToStaticMarkup(createElement(ProjectConfigEditor, { serverId: "s", project: "shop", ...common }));
    expect(project).toContain("1 error");
    expect(project).toContain("Fix the errors to save.");
    expect(renderToStaticMarkup(createElement(ServerConfigEditor, { serverId: "s", ...common }))).toContain("1 error");
  });

  it("shows no save to a reader, and the versions with the one in force", () => {
    expect(renderToStaticMarkup(createElement(ProjectConfigEditor, { serverId: "s", project: "shop", ...common, canEdit: false }))).not.toContain("Save");
    const html = renderToStaticMarkup(createElement(ConfigVersions, { serverId: "s", project: "shop", versions: [{ id: 2, at: "2026-11-30T10:00:00Z", source: "Dashboard or API", current: true }, { id: 1, at: "2026-11-29T10:00:00Z", source: "Restore", current: false }], currentContent: "", baseHash: "h", canEdit: true }));
    expect(html).toContain("In force");
    expect(html).toContain("v1");
    expect(html).toContain("Restore");
    expect(renderToStaticMarkup(createElement(ConfigVersions, { serverId: "s", project: "shop", versions: [], currentContent: "", baseHash: "h", canEdit: true }))).toContain("No version is kept yet.");
  });
});
