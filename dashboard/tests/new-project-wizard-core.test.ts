import { describe, expect, it } from "vitest";
import type { Capabilities } from "@/contract/types";
import { anonymousTriggerNote, blockers, connectionNeeds, doorOf, hostIssue, imageIssue, imageName, imageService, initialServer, initialTrigger, nameIssue, optionsOf, pickerOfType, pinnedRefNote, portIssue, slugName, unroutedServices, wizardHref, type WizardServer } from "@/lib/new-project-wizard-core";
import { projectNameOf, renderProject } from "@/lib/project-file-core";
import { detectStack, manualDraft, type ServiceDraft } from "@/lib/stack-detect-core";

const servers: WizardServer[] = [
  { id: "a", name: "alpha", projects: ["shop"] },
  { id: "b", name: "beta", projects: [], unusable: "read-only" },
];

describe("doors and addresses", () => {
  it("knows the door from the address", () => {
    expect(doorOf({ door: "image" })).toBe("image");
    expect(doorOf({ door: "import" })).toBe("import");
    expect(doorOf({ repo: "a/b" })).toBe("repository");
    expect(doorOf({ door: "nope" })).toBeNull();
    expect(wizardHref({ door: "image", server: "a" })).toBe("/projects/new?door=image&server=a");
    expect(wizardHref()).toBe("/projects/new");
  });

  it("starts on the asked server when it is usable, else on the only usable one", () => {
    expect(initialServer(servers, "a")).toBe("a");
    expect(initialServer(servers, "b")).toBe("a");
    expect(initialServer([servers[0], { ...servers[0], id: "c" }], undefined)).toBeNull();
  });
});

describe("names, hosts, images", () => {
  it("makes names from repositories and images", () => {
    expect(slugName("Acme/Shop-Front.js")).toBe("shop-front-js");
    expect(slugName("ghcr.io/me/blog:1.2")).toBe("blog");
    expect(imageName("traefik/whoami:v1.10.3")).toBe("whoami");
    expect(slugName("///")).toBe("project");
  });

  it("refuses a bad name and a name the server already has", () => {
    expect(nameIssue("", [])).toContain("name");
    expect(nameIssue("Bad Name", [])).toContain("lowercase");
    expect(nameIssue("shop", ["shop"])).toContain("already has");
    expect(nameIssue("blog", ["shop"])).toBeNull();
  });

  it("checks hosts, images and ports", () => {
    expect(hostIssue("")).toBeNull();
    expect(hostIssue("app.example.com")).toBeNull();
    expect(hostIssue("localhost")).not.toBeNull();
    expect(imageIssue("traefik/whoami:v1")).toBeNull();
    expect(imageIssue("bad image")).not.toBeNull();
    expect(imageIssue("")).not.toBeNull();
    expect(portIssue("8080")).toBeNull();
    expect(portIssue("0")).not.toBeNull();
    expect(portIssue("99999")).not.toBeNull();
    expect(portIssue("80a")).not.toBeNull();
  });

  it("writes the image door's file", () => {
    const s = imageService({ image: "traefik/whoami:v1.10.3", port: "80", healthPath: "healthz" }, "whoami");
    const text = renderProject({ project: "whoami", branch: "main", trigger: { kind: "auto" }, services: [s], hosts: { whoami: "who.example.com" }, connections: {} });
    expect(text).toBe(["schema: 2", "project: whoami", "services:", "  whoami:", "    kind: container", "    image: traefik/whoami:v1.10.3", "    run: {port: 80, health: {path: /healthz}}", "routes:", "  - {host: who.example.com, to: whoami}", ""].join("\n"));
    expect(imageService({ image: "x", port: "80", healthPath: "" }, "x").run?.health).toEqual({ tcp: { port: 80 } });
    expect(renderProject({ project: "whoami", branch: "main", trigger: { kind: "auto" }, services: [s], hosts: {}, connections: {}, privateNetwork: true })).toContain("project: whoami\nnetwork: private\nservices:");
  });

  it("rehearses the migrations of the platform's database, on an agent that can", () => {
    const web = { name: "web", kind: "container" as const, secrets: [], needs: [], usesDatabase: ["db"], beforeActivate: [{ name: "migrate", command: ["migrate"] }] } as unknown as ServiceDraft;
    const of = (rehearsal: boolean, s: ServiceDraft) => renderProject({ project: "shop", branch: "main", trigger: { kind: "auto" }, services: [s], hosts: {}, connections: {}, rehearsal });
    expect(of(true, web)).toContain("- {name: migrate, rehearse: true, run: {command: [migrate]}}");
    expect(of(false, web)).toContain("- {name: migrate, run: {command: [migrate]}}");
    expect(of(true, { ...web, usesDatabase: [] })).not.toContain("rehearse");
  });
});

describe("what the proposal lacks", () => {
  it("lists the connection types once with who reads them, and narrows a picker to one", () => {
    const bot = { ...manualDraft("bot", "bot"), needs: ["discord"] };
    const bot2 = { ...manualDraft("bot", "bot2"), needs: ["discord", "telegram"] };
    expect(connectionNeeds([bot, bot2])).toEqual([{ type: "discord", services: ["bot", "bot2"] }, { type: "telegram", services: ["bot2"] }]);
    const data = { slot: "service", types: [{ name: "discord" }, { name: "s3" }], options: [{ ref: "discord/a", type: "discord", summary: "", assigned: true }, { ref: "s3/b", type: "s3", summary: "", assigned: true }] } as never;
    const narrowed = pickerOfType(data, "discord");
    expect(narrowed.options.map((o) => o.ref)).toEqual(["discord/a"]);
    expect(narrowed.types).toHaveLength(1);
  });

  it("lists what stops the creation, and the services nobody can reach", () => {
    const web = manualDraft("web-image", "web");
    const content = "schema: 2\nproject: shop\n";
    expect(blockers({ name: "shop", server: servers[0], hosts: {}, content }).map((b) => b.field)).toEqual(["name"]);
    expect(blockers({ name: "blog", server: servers[0], hosts: { web: "nope" }, content }).map((b) => b.field)).toEqual(["host", "file"]);
    expect(blockers({ name: "blog", server: servers[1], hosts: {}, content: "schema: 2\nproject: blog\n" }).map((b) => b.message)[0]).toContain("read-only");
    expect(blockers({ name: "blog", server: null, hosts: {}, content: "" }).map((b) => b.field)).toEqual(["server", "file"]);
    expect(blockers({ name: "blog", server: servers[0], hosts: {}, content: "schema: 2\nproject: blog\n" })).toEqual([]);
    expect(unroutedServices([web], {})).toEqual(["web"]);
    expect(unroutedServices([web], { web: "a.example.com" })).toEqual([]);
  });

  it("reads the project's name from a file", () => {
    expect(projectNameOf("# c\nschema: 2\nproject: my-app # x\nservices: {}\n")).toBe("my-app");
    expect(projectNameOf('project: "blog"\n')).toBe("blog");
    expect(projectNameOf("services: {}\n")).toBeNull();
  });
});

describe("the registry's options", () => {
  const caps = { capabilities: [{ family: "trigger", name: "push", state: "I", summary: "p" }, { family: "trigger", name: "workflow", state: "I", summary: "w" }, { family: "trigger", name: "webhook", state: "R", summary: "h" }], connection_types: [], events: [] } as Capabilities;

  it("marks what the wizard writes, what is set in the file, and what is planned", () => {
    expect(optionsOf(caps, "trigger", ["push"]).map((o) => [o.name, o.offered, o.planned])).toEqual([["push", true, false], ["workflow", false, false], ["webhook", false, true]]);
    expect(optionsOf(undefined, "trigger", [])).toEqual([]);
  });
});

describe("a repository read with no GitHub connection", () => {
  const next = detectStack({ files: ["package.json"], texts: { "package.json": JSON.stringify({ dependencies: { next: "15" }, scripts: { start: "next start" } }) } }).services;
  const file = (trigger: Parameters<typeof renderProject>[0]["trigger"]) => renderProject({ project: "shop", source: { repo: "acme/shop" }, branch: "main", trigger, services: next, hosts: {}, connections: {} });

  it("starts with no trigger, and the file says nothing a push could not do", () => {
    expect(initialTrigger(true)).toEqual({ kind: "manual" });
    expect(initialTrigger(false)).toEqual({ kind: "auto" });
    expect(file(initialTrigger(true))).not.toContain("on:");
    expect(file(initialTrigger(true))).toContain("source: {repo: acme/shop}");
    // The connected path writes what it always wrote.
    expect(file(initialTrigger(false))).toContain("on: {push: {branches: [main]}}");
    // A push the operator asks for is written, with the warning that says it needs GitHub.
    expect(file({ kind: "push" })).toContain("on: {push: {branches: [main]}}");
  });

  it("says in one place how it gets deployed, and only for a repository read without GitHub", () => {
    expect(anonymousTriggerNote(true, { kind: "manual" }, "main")).toBe(
      "Read as a public repository, with no GitHub connection: nothing tells Keelson about a push. Creating the project deploys it once; after that, deploy from its service page (Deploy latest of main). Connect GitHub in Settings > Integrations to make every push deploy it.",
    );
    expect(anonymousTriggerNote(true, { kind: "push" }, "main")).toContain("only works once GitHub is connected");
    expect(anonymousTriggerNote(false, { kind: "manual" }, "main")).toBeNull();
  });

  it("says what a tag or a commit means for a project that follows a branch", () => {
    expect(pinnedRefNote({ name: "main", kind: "branch" }, "main")).toBeNull();
    expect(pinnedRefNote({ name: "v1.2.0", kind: "tag" }, "main")).toBe("Read at the tag v1.2.0. The project follows the branch main: to deploy exactly that tag's commit, name its hash in the deploy dialog.");
    expect(pinnedRefNote({ name: "a".repeat(40), kind: "commit" }, "main")).toContain("the commit aaaaaaa");
  });
});
