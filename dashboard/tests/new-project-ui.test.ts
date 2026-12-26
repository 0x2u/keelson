import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { WizardServer } from "@/lib/new-project-wizard-core";
import { optionsOf } from "@/lib/new-project-wizard-core";
import { detectStack } from "@/lib/stack-detect-core";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), usePathname: () => "/projects/new" }));
vi.mock("@/app/new-project-actions", () => ({ inspectRepoAction: async () => ({ ok: false, error: "x" }), createProjectAction: async () => ({ ok: false, error: "x", code: "invalid", issues: [] }) }));
vi.mock("@/app/project-config-actions", () => ({ validateProjectConfigAction: async () => ({ ok: true, value: { issues: [] } }) }));
vi.mock("@/app/connections-actions", () => ({}));
vi.mock("@/components/connections/ConnectionPicker", () => ({ ConnectionPicker: ({ id }: { id: string }) => createElement("div", { "data-picker": id }) }));

const { TooltipProvider } = await import("@/components/ui/overlay");
const { NewProjectDoors } = await import("@/components/new-project/NewProjectDoors");
const { OptionList } = await import("@/components/new-project/OptionList");
const { ShapeStep } = await import("@/components/new-project/ShapeStep");
const { ProposalFile } = await import("@/components/new-project/ProposalFile");
const { SourceStep } = await import("@/components/new-project/SourceStep");
const { ProjectCard } = await import("@/components/new-project/ProjectCard");

const h = createElement as unknown as (type: unknown, props: object | null) => ReactElement;
const html = (type: unknown, props: object) => renderToStaticMarkup(createElement(TooltipProvider, null, h(type, props)));

const caps = {
  capabilities: [
    { family: "source_provider", name: "github", state: "I", summary: "GitHub" },
    { family: "source_provider", name: "gitlab", state: "R", summary: "GitLab webhooks" },
    { family: "trigger", name: "push", state: "I", summary: "push" },
    { family: "trigger", name: "poll", state: "R", summary: "poll" },
    { family: "kind", name: "process", state: "R", summary: "a unit" },
  ],
  connection_types: [],
  events: [],
} as never;

const servers: WizardServer[] = [{ id: "a", name: "alpha", projects: [] }];

describe("the doors", () => {
  it("shows the three ways in, each a link that keeps the server asked for, with the planned providers faded", () => {
    const markup = html(NewProjectDoors, { githubConnected: false, server: "a", providers: optionsOf(caps, "source_provider", ["github"]) });
    expect(markup).toContain("From a repository");
    expect(markup).toContain("From an image");
    expect(markup).toContain("Import a project file");
    expect(markup).toContain('href="/projects/new?door=repository&amp;server=a"');
    expect(markup).toContain('href="/projects/new?door=image&amp;server=a"');
    expect(markup).toContain('href="/projects/new?door=import&amp;server=a"');
    expect(markup).toContain('data-state="planned"');
    expect(markup).toContain("gitlab");
    expect(markup).toContain("GitHub is not connected");
    expect(html(NewProjectDoors, { githubConnected: true, providers: [] })).not.toContain("GitHub is not connected");
  });
});

describe("option lists", () => {
  it("marks written, set-in-the-file and planned entries", () => {
    const markup = renderToStaticMarkup(createElement(OptionList, { label: "Triggers", options: optionsOf(caps, "trigger", ["push"]) }));
    expect(markup).toContain('data-state="offered"');
    expect(markup).toContain('data-state="planned"');
    expect(markup).toContain("Planned");
    expect(renderToStaticMarkup(createElement(OptionList, { label: "x", options: [] }))).toBe("");
  });
});

describe("the project card", () => {
  it("says a taken name would replace the server's project", () => {
    const markup = html(ProjectCard, { name: "shop", onName: () => undefined, server: "a", onServer: () => undefined, servers: [{ id: "a", name: "alpha", projects: ["shop"] }] });
    expect(markup).toContain("already has a project called shop");
  });

  it("says why a server is not offered", () => {
    const markup = html(ProjectCard, { server: null, onServer: () => undefined, servers: [...servers, { id: "b", name: "beta", projects: [], unusable: "the agent does not answer" }] });
    expect(markup).toContain("Not offered");
    expect(markup).toContain("the agent does not answer");
  });
});

describe("the shape step", () => {
  it("lists the detected services with their reason, a host field for the routed ones and a picker for the connections they need", () => {
    const files = { "package.json": JSON.stringify({ dependencies: { "discord.js": "1" }, scripts: { start: "node ." } }) };
    const d = detectStack({ files: Object.keys(files), texts: files });
    const markup = html(ShapeStep, {
      state: { name: "helper", server: "a", excluded: [], hosts: {}, runs: {}, connections: {}, trigger: { kind: "auto" }, branch: "main" },
      onState: () => undefined,
      servers,
      pickers: { a: { slot: "service", serverId: "a", types: [], options: [] } },
      services: d.services,
      notes: ["a note"],
      triggers: optionsOf(caps, "trigger", ["push"]),
      kinds: optionsOf(caps, "kind", []),
      onAddManual: () => undefined,
    });
    expect(markup).toContain('data-service="bot"');
    expect(markup).toContain("a bot that connects out to discord");
    expect(markup).toContain('data-picker="connection-discord"');
    expect(markup).not.toContain('id="host-bot"');
    expect(markup).toContain("a note");
    expect(markup).toContain("Planned");
  });
});

describe("the file step and the source step", () => {
  it("shows the editor, what stops the creation and the unreachable services, with Create disabled", () => {
    const markup = html(ProposalFile, { name: "blog", server: null, content: "schema: 2\n", onChange: () => undefined, proposed: { edited: true }, onRegenerate: () => undefined, blockers: [{ field: "server", message: "Choose the server it runs on." }], warnings: ["web"] });
    expect(markup).toContain("Choose the server it runs on.");
    expect(markup).toContain("Take the proposal back");
    expect(markup).toContain("Reachable by nobody");
    expect(markup).toContain("Edited by hand");
    expect(markup).toMatch(/<button[^>]* disabled=""[^>]*>(?:(?!<\/button>).)*Create blog/);
  });

  it("offers no proposal to take back for an imported file", () => {
    const markup = html(ProposalFile, { name: "", server: "a", content: "", onChange: () => undefined, blockers: [], warnings: [] });
    expect(markup).not.toContain("Take the proposal back");
    expect(markup).toContain("Paste the file");
  });

  it("asks for a repository, offering the ones that can be read", () => {
    const markup = html(SourceStep, { repos: [{ fullName: "acme/shop", defaultBranch: "main", private: true }], providers: [], onFound: () => undefined, onCheckout: () => undefined });
    expect(markup).toContain('value="acme/shop"');
    expect(markup).toContain("Read the repository");
  });
});

describe("a public repository read with no GitHub connection", () => {
  const props = (anonymous: boolean, trigger: { kind: "manual" } | { kind: "push" }) => ({
    state: { name: "shop", server: "a", excluded: [], hosts: {}, runs: {}, connections: {}, trigger, branch: "main" },
    onState: () => undefined,
    servers,
    pickers: {},
    services: [],
    notes: [],
    triggers: optionsOf(caps, "trigger", ["push"]),
    kinds: optionsOf(caps, "kind", []),
    onAddManual: () => undefined,
    anonymous,
  });

  it("says nothing tells Keelson about a push, and offers the trigger that is honest", () => {
    const markup = html(ShapeStep, props(true, { kind: "manual" }));
    expect(markup).toContain("No push webhook");
    expect(markup).toContain("Deploy latest of main");
    expect(markup).toContain("On demand");
    expect(markup).not.toContain('id="deploy-branch"');
  });

  it("warns that a push trigger only works once GitHub is connected, and says nothing for the connected path", () => {
    expect(html(ShapeStep, props(true, { kind: "push" }))).toContain("only works once GitHub is connected");
    expect(html(ShapeStep, props(false, { kind: "push" }))).not.toContain("No push webhook");
  });

  it("asks for a repository in any of its forms, and for a branch, tag or commit", () => {
    const markup = html(SourceStep, { repos: [], providers: [], onFound: () => undefined, onCheckout: () => undefined });
    expect(markup).toContain("A public repository needs no GitHub connection");
    expect(markup).toContain("Branch, tag or commit");
    expect(markup).toContain("owner/name");
  });
});
