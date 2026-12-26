import { blockers, doorOf, type Blocker, type DoorId, type WizardServer } from "@/lib/new-project-wizard-core";
import { flow, PRIVATE_NETWORK, scalar } from "@/lib/project-file-core";
import { TEMPLATES, type Template } from "@/lib/templates-data";
import type { BackupTarget } from "@/lib/service-edit-core";
import { volumeDatabase, volumeDatabaseName } from "@/lib/volume-backup-core";

// The template door of the new-project wizard: which template an address asks for, the project file a template and the two
// answers of the review step (the project's name, a domain) write, and what stops it from being created. Pure.

/** The `door` an address carries for this door. The wizard's own doors are typed apart: this one has its own steps. */
export const TEMPLATE_DOOR = "template";

/** What the New project page shows for an address: the doors, one of the wizard's doors, the grid of templates, or the review step of one template. */
export type NewProjectView = { kind: "doors" } | { kind: "door"; door: DoorId } | { kind: "templates" } | { kind: "template"; template: Template };

export function viewOf(query: { door?: string; repo?: string; template?: string }): NewProjectView {
  if (query.door === TEMPLATE_DOOR) {
    const template = templateOf(query.template);
    return template === null ? { kind: "templates" } : { kind: "template", template };
  }
  const door = doorOf(query);
  return door === null ? { kind: "doors" } : { kind: "door", door };
}

/** The template an address asks for, or null. */
export function templateOf(id: string | undefined): Template | null {
  return TEMPLATES.find((t) => t.id === id) ?? null;
}

/** The address of the template door: the grid, or the review step of one template; the server asked for is kept. */
export function templateHref(query: { template?: string; server?: string } = {}): string {
  const params = new URLSearchParams({ door: TEMPLATE_DOOR });
  if (query.template) params.set("template", query.template);
  if (query.server) params.set("server", query.server);
  return `/projects/new?${params.toString()}`;
}

/** The name of the one volume a template with data declares. */
export const TEMPLATE_VOLUME = "data";

/** A host as it is written in the file: what routes compare is lowercase and trimmed. */
const hostOf = (host: string): string => host.trim().toLowerCase();

/**
 * The project file of a template for a project name and an optional domain, in the shape of docs/examples. An app that keeps
 * data is replaced in place and never runs twice at once: two instances on one SQLite file would corrupt it. The variables that
 * carry the domain are written only when there is one. With a backup key known (`backup`), the volume is saved every night.
 */
export function renderTemplate(t: Template, input: { name: string; host: string; backup?: BackupTarget; privateNetwork?: boolean }): string {
  const host = hostOf(input.host);
  const env = { ...t.env, ...(host === "" ? {} : Object.fromEntries(Object.entries(t.hostEnv ?? {}).map(([k, v]) => [k, v.replaceAll("{host}", host)]))) };
  const lines = [`# Started from the ${t.name} template. Edit freely: the agent checks the text as you type.`, "schema: 2", `project: ${scalar(input.name === "" ? t.id : input.name)}`, ...(input.privateNetwork ? [PRIVATE_NETWORK] : []), "services:", `  ${scalar(t.id)}:`, "    kind: container", `    image: ${scalar(t.image)}`];
  if (Object.keys(env).length > 0) lines.push(`    env: ${flow(env)}`);
  const health = { path: t.health };
  if (t.data === undefined) {
    lines.push(`    run: ${flow({ port: t.port, health })}`);
  } else {
    lines.push("    run:", "      strategy: replace", "      order: stop_first", `      port: ${t.port}`, `      health: ${flow(health)}`, `      volumes: ${flow([`${TEMPLATE_VOLUME}:${t.data}`])}`);
    if (input.backup) {
      const { backups, ...service } = volumeDatabase(TEMPLATE_VOLUME, input.backup);
      lines.push(`  ${volumeDatabaseName(undefined, TEMPLATE_VOLUME)}:`, ...Object.entries(service).map(([k, v]) => `    ${k}: ${v}`), `    backups: ${flow(backups)}`);
    }
    lines.push(`resources: ${flow({ volumes: { [TEMPLATE_VOLUME]: {} } })}`);
  }
  if (host !== "") lines.push("routes:", `  - ${flow({ host, to: t.id })}`);
  return `${lines.join("\n")}\n`;
}

/** What a template needs, as the card says it: its port, its volume, its domain. */
export function templateNeeds(t: Template): string[] {
  return [`Port ${t.port}`, t.data === undefined ? "No data to keep" : "A volume for its data", t.requiresDomain === undefined ? "A domain, optional" : "A domain"];
}

/** What stops a template's project from being created now: the wizard's own checks, and a domain when the app is not usable without one. */
export function templateBlockers(input: { template: Template; name: string; server: WizardServer | null; host: string; content: string }): Blocker[] {
  const out = blockers({ name: input.name, server: input.server, hosts: { [input.template.id]: input.host }, content: input.content });
  if (input.template.requiresDomain !== undefined && hostOf(input.host) === "") out.push({ field: "host", message: `${input.template.name} needs a domain: ${input.template.requiresDomain}` });
  return out;
}

/** The services said unreachable before creating: the one of the template when it has no domain (an app that needs one is blocked instead). */
export function templateWarnings(t: Template, host: string): string[] {
  return hostOf(host) === "" && t.requiresDomain === undefined ? [t.id] : [];
}
