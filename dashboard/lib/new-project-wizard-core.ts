import type { Capabilities, Capability, CapabilityFamily } from "@/contract/types";
import { isHostname } from "@/lib/address-core";
import { splitRef } from "@/lib/image-ref-core";
import type { PickerData } from "@/lib/connections-core";
import { projectNameOf, routesOf, type TriggerChoice } from "@/lib/project-file-core";
import type { ServiceDraft } from "@/lib/stack-detect-core";

// The new-project wizard's own rules, apart from the stack detection and the writing of the file: the three doors, the names
// and hosts that are typed, the image door's single service, which connections the proposal still lacks, and what the
// capability registry says about the options the forms offer. Pure.

export type DoorId = "repository" | "image" | "import";

const DOORS: readonly DoorId[] = ["repository", "image", "import"];

/** The door an address asks for: one of the three, `repository` when a repository is named, none otherwise (the page shows the doors). */
export function doorOf(query: { door?: string; repo?: string }): DoorId | null {
  if (DOORS.includes(query.door as DoorId)) return query.door as DoorId;
  return query.repo !== undefined && query.repo !== "" ? "repository" : null;
}

/** The address of the wizard, with the door and what it was opened for. */
export function wizardHref(query: { door?: DoorId; server?: string; repo?: string } = {}): string {
  const params = new URLSearchParams();
  for (const key of ["door", "server", "repo"] as const) {
    const value = query[key];
    if (value !== undefined && value !== "") params.set(key, value);
  }
  const text = params.toString();
  return text === "" ? "/projects/new" : `/projects/new?${text}`;
}

/** A repository the wizard offers: the ones the GitHub connection can read, with their default branch when it is known. */
export interface PickableRepo {
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

/** A server a project can go to, or one that cannot and why. */
export interface WizardServer {
  id: string;
  name: string;
  /** Projects the server already holds: a new one must not take their name. */
  projects: string[];
  /** Why the project cannot go here; absent when it can. */
  unusable?: string;
  /** Its agent gives a project a network of its own: a new project gets one. An older agent refuses the key. */
  privateNetwork?: boolean;
  /** Its agent tries a migration on a copy of the database first: the migrations of a new project ask for it. */
  rehearsal?: boolean;
  /** Its agent keeps the files a program writes (`build.keep`). An older one refuses the key. */
  keptFiles?: boolean;
  /** Its agent gives a service the address of another. An older one refuses the key. */
  serviceAddress?: boolean;
  /** Its agent runs a MySQL, and gives the parts of the address of a database. */
  mysql?: boolean;
}

/** Whether the agent has a feature of the "runtime" family; an older one refuses the keys that go with it. */
export const hasRuntime = (capabilities: readonly Capability[], name: string): boolean => capabilities.some((c) => c.family === "runtime" && c.name === name && c.state === "I");

/** The server to start on: the one the address asked for when it can take the project, else the only one that can. */
export function initialServer(servers: readonly WizardServer[], asked: string | undefined): string | null {
  const usable = servers.filter((s) => s.unusable === undefined);
  const wanted = usable.find((s) => s.id === asked);
  if (wanted) return wanted.id;
  return usable.length === 1 ? usable[0].id : null;
}

// ---- Names ------------------------------------------------------------------------------------------------------------------------

/** The name a project can have: it ends up in a URL, in container names and as a key of the file. */
export const PROJECT_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** A project's name made from a repository ("Acme/Shop-Front.js" → "shop-front-js") or an image ("ghcr.io/me/blog:1" → "blog"). */
export function slugName(source: string): string {
  const last = source.split("/").pop() ?? "";
  const base = last.replace(/[:@].*$/, "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "");
  return base.slice(0, 63) || "project";
}

/** What is wrong with the project's name, or null. `existing` are the projects of the chosen server: one with that name would be overwritten. */
export function nameIssue(name: string, existing: readonly string[]): string | null {
  if (name === "") return "Give the project a name.";
  if (!PROJECT_NAME.test(name)) return "Use lowercase letters, digits, - and _, starting with a letter or digit (at most 63 characters).";
  if (existing.includes(name)) return `The server already has a project called ${name}: its file would be replaced. Choose another name, or edit that project's file.`;
  return null;
}

/** What is wrong with a host typed for a route, or null. An empty host is fine: the service gets no route. */
export function hostIssue(host: string): string | null {
  const h = host.trim();
  if (h === "") return null;
  if (!isHostname(h.toLowerCase())) return "That is not a host name: write something like app.example.com.";
  return null;
}

// ---- The image door -----------------------------------------------------------------------------------------------------------------

/** The characters an image reference is made of; the agent checks the rest by pulling it. */
const IMAGE_REF = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/;

export function imageIssue(ref: string): string | null {
  const r = ref.trim();
  if (r === "") return "Name an image, such as traefik/whoami:v1.10.3.";
  if (!IMAGE_REF.test(r) || /\s/.test(r)) return "That is not an image reference: write repository[:tag], such as ghcr.io/me/web:1.4.";
  return null;
}

export function portIssue(text: string): string | null {
  if (!/^\d{1,5}$/.test(text.trim())) return "A port is a number between 1 and 65535.";
  const n = Number(text);
  return n >= 1 && n <= 65535 ? null : "A port is a number between 1 and 65535.";
}

export interface ImageInput {
  image: string;
  port: string;
  /** The path of the HTTP probe; empty means the port is only checked to accept a connection. */
  healthPath: string;
}

/** The one service an image door runs: a container of that image behind a port. */
export function imageService(input: ImageInput, name: string): ServiceDraft {
  const port = Number(input.port);
  const path = input.healthPath.trim();
  return {
    name,
    kind: "container",
    stack: "image",
    why: `The image ${input.image.trim()} runs as it is, on port ${port}.`,
    dir: "",
    image: input.image.trim(),
    run: { port, health: path === "" ? { tcp: { port } } : { path: path.startsWith("/") ? path : `/${path}` } },
    needs: [],
    secrets: [],
    routed: true,
  };
}

/** The name an image suggests for the project and its service: the last part of the repository. */
export const imageName = (ref: string): string => slugName(splitRef(ref.trim()).repository);

// ---- What the proposal still lacks -----------------------------------------------------------------------------------------

export interface ConnectionNeed {
  /** The connection type ("discord"). */
  type: string;
  /** The services that read it. */
  services: string[];
}

/** The connection types the services read, with who reads each, in the order they appear. */
export function connectionNeeds(services: readonly ServiceDraft[]): ConnectionNeed[] {
  const out = new Map<string, string[]>();
  for (const s of services) for (const type of s.needs) out.set(type, [...(out.get(type) ?? []), s.name]);
  return [...out].map(([type, names]) => ({ type, services: names }));
}

/** A picker's data narrowed to one connection type: the options and the types that Add may create. */
export function pickerOfType(data: PickerData, type: string): PickerData {
  return { ...data, types: data.types.filter((t) => t.name === type), options: data.options.filter((o) => o.type === type) };
}

export interface Blocker {
  field: "name" | "server" | "host" | "file";
  message: string;
}

/** What stops the project from being created now, in the order the operator meets it. The agent's verdict on the file comes on top of these. */
export function blockers(input: { name: string; server: WizardServer | null; hosts: Readonly<Record<string, string>>; content: string }): Blocker[] {
  const out: Blocker[] = [];
  const name = nameIssue(input.name, input.server?.projects ?? []);
  if (name !== null) out.push({ field: "name", message: name });
  if (input.server === null) out.push({ field: "server", message: "Choose the server it runs on." });
  else if (input.server.unusable !== undefined) out.push({ field: "server", message: `${input.server.name} cannot take it: ${input.server.unusable}.` });
  for (const [service, host] of Object.entries(input.hosts)) {
    const issue = hostIssue(host);
    if (issue !== null) out.push({ field: "host", message: `${service}: ${issue}` });
  }
  if (input.content.trim() === "") out.push({ field: "file", message: "The file is empty." });
  else if (projectNameOf(input.content) !== input.name) out.push({ field: "file", message: `The file's project: line must say ${input.name}.` });
  return out;
}

/** The services of a proposal that answer HTTP and have no host yet: said before creating, because they would be unreachable. */
export function unroutedServices(services: readonly ServiceDraft[], hosts: Readonly<Record<string, string>>): string[] {
  const routed = new Set(routesOf(services, hosts).flatMap((r) => r.to));
  return services.filter((s) => s.routed && !routed.has(s.name)).map((s) => s.name);
}

// ---- The registry's options -----------------------------------------------------------------------------------------------

export interface Option {
  name: string;
  summary: string;
  /** The wizard can write it. A capability that is implemented but is not offered here is set in the file. */
  offered: boolean;
  /** Reserved in the registry: shown, never chosen. */
  planned: boolean;
}

/** The entries of one family of the registry as a form lists them. `offered` names the ones the wizard itself writes. */
export function optionsOf(caps: Capabilities | undefined, family: CapabilityFamily, offered: readonly string[]): Option[] {
  const entries: readonly Capability[] = caps?.capabilities.filter((c) => c.family === family) ?? [];
  return entries.map((c) => ({ name: c.name, summary: c.summary, planned: c.state === "R", offered: c.state === "I" && offered.includes(c.name) }));
}

/** What a push or a tag starts: the triggers the wizard writes. The others of the registry are listed, not offered. */
export const WRITTEN_TRIGGERS = ["push", "tag"] as const;
/** The source providers the wizard can read a repository from. */
export const WRITTEN_PROVIDERS = ["github"] as const;

/** The trigger a repository starts with: a repository read with no GitHub credential cannot be told of a push, so it is deployed on demand; one read through the connection keeps the services' own. */
export const initialTrigger = (anonymous: boolean): TriggerChoice => (anonymous ? { kind: "manual" } : { kind: "auto" });

/** What to say about how a repository that was read without GitHub gets deployed, or null when a connection read it. `branch` is the one the project follows. */
export function anonymousTriggerNote(anonymous: boolean, trigger: TriggerChoice, branch: string): string | null {
  if (!anonymous) return null;
  const where = branch === "" ? "the default branch" : branch;
  return trigger.kind === "manual"
    ? `Read as a public repository, with no GitHub connection: nothing tells Keelson about a push. Creating the project deploys it once; after that, deploy from its service page (Deploy latest of ${where}). Connect GitHub in Settings > Integrations to make every push deploy it.`
    : "Read as a public repository, with no GitHub connection: this trigger only works once GitHub is connected in Settings > Integrations. Until then, deploy from the service page.";
}

/** What to tell when the repository was read at a tag or a commit: the file is proposed from it, the project follows a branch. */
export function pinnedRefNote(ref: { name: string; kind: "branch" | "tag" | "commit" }, branch: string): string | null {
  if (ref.kind === "branch") return null;
  const what = ref.kind === "tag" ? `the tag ${ref.name}` : `the commit ${ref.name.slice(0, 7)}`;
  return `Read at ${what}. The project follows ${branch === "" ? "the default branch" : `the branch ${branch}`}: to deploy exactly ${ref.kind === "tag" ? "that tag's commit" : "that commit"}, name its hash in the deploy dialog.`;
}
