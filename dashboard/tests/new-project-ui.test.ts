import { createElement } from "react";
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

const { NewProjectDoors } = await import("@/components/new-project/NewProjectDoors");
const { OptionList } = await import("@/components/new-project/OptionList");
const { ShapeStep } = await import("@/components/new-project/ShapeStep");
const { ProposalFile } = await import("@/components/new-project/ProposalFile");
const { SourceStep } = await import("@/components/new-project/SourceStep");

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
  it("shows the three ways in, with the planned providers greyed", () => {
    const html = renderToStaticMarkup(createElement(NewProjectDoors, { githubConnected: false, providers: optionsOf(caps, "source_provider", ["github"]) }));
    expect(html).toContain("From a repository");
    expect(html).toContain("From an image");
    expect(html).toContain("Import a project file");
    expect(html).toContain("door=image");
    expect(html).toContain("door=import");
    expect(html).toContain('data-state="planned"');
    expect(html).toContain("gitlab");
    expect(html).toContain("GitHub is not connected");
  });
});

describe("option lists", () => {
  it("marks written, set-in-the-file and planned entries", () => {
    const html = renderToStaticMarkup(createElement(OptionList, { label: "Triggers", options: optionsOf(caps, "trigger", ["push"]) }));
    expect(html).toContain('data-state="offered"');
    expect(html).toContain('data-state="planned"');
    expect(html).toContain("Planned");
    expect(renderToStaticMarkup(createElement(OptionList, { label: "x", options: [] }))).toBe("");
  });
});

describe("the shape step", () => {
  it("lists the detected services with their reason, a host field for the routed ones and a picker for the connections they need", () => {
    const files = { "package.json": JSON.stringify({ dependencies: { "discord.js": "1" }, scripts: { start: "node ." } }) };
    const d = detectStack({ files: Object.keys(files), texts: files });
    const html = renderToStaticMarkup(
      createElement(ShapeStep, {
        state: { name: "helper", server: "a", excluded: [], hosts: {}, connections: {}, trigger: { kind: "auto" }, branch: "main" },
        onState: () => undefined,
        servers,
        pickers: { a: { slot: "service", serverId: "a", types: [], options: [] } },
        services: d.services,
        notes: ["a note"],
        triggers: optionsOf(caps, "trigger", ["push"]),
        kinds: optionsOf(caps, "kind", []),
        onAddManual: () => undefined,
      }),
    );
    expect(html).toContain('data-service="bot"');
    expect(html).toContain("a bot that connects out to discord");
    expect(html).toContain('data-picker="connection-discord"');
    expect(html).not.toContain('id="host-bot"');
    expect(html).toContain("a note");
    expect(html).toContain("Planned");
  });
});

describe("the file step and the source step", () => {
  it("shows the editor, what stops the creation and the unreachable services", () => {
    const html = renderToStaticMarkup(
      createElement(ProposalFile, { name: "blog", server: null, content: "schema: 2\n", onChange: () => undefined, proposed: { edited: true }, onRegenerate: () => undefined, blockers: [{ field: "server", message: "Choose the server it runs on." }], warnings: ["web"] }),
    );
    expect(html).toContain("Choose the server it runs on.");
    expect(html).toContain("Take the proposal back");
    expect(html).toContain("Reachable by nobody");
    expect(html).toContain("Edited by hand");
    expect(html).toContain("disabled");
  });

  it("asks for a repository, offering the ones that can be read", () => {
    const html = renderToStaticMarkup(createElement(SourceStep, { repos: [{ fullName: "acme/shop", defaultBranch: "main", private: true }], providers: [], onFound: () => undefined, onCheckout: () => undefined }));
    expect(html).toContain('value="acme/shop"');
    expect(html).toContain("Read the repository");
  });
});
