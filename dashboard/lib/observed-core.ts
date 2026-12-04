import type { AdoptResult, Observed, ProjectView } from "@/contract/types";
import { DEFAULT_ENVIRONMENT } from "@/lib/projects-core";

// Adopting an observed container: the agent writes a service from the container's real state into a project's file, then
// manages the running container as it is. What the operator chooses is where (a project of this server, or a new one) and
// under which name.
//
// The environment is always production. A project's services are shared by all its environments (an environment only patches
// them), so adopting into another one would declare the service in production too, and the agent refuses it.

/** The names the agent accepts for a project and a service. */
export const NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** The environment an adopted container serves in: the only one the agent adopts into. */
export const ADOPT_ENVIRONMENT = DEFAULT_ENVIRONMENT;

/** A service name made of a container's: Docker allows capitals, dots and a leading underscore, a file does not. */
export function suggestedService(container: string): string {
  const name = container
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, 63);
  return NAME.test(name) ? name : "service";
}

/** A project the service can be added to: the hash is the file the write is made on. */
export interface AdoptTarget {
  project: string;
  hash: string;
}

/** The projects of the server, by name. */
export function adoptTargets(projects: readonly ProjectView[]): AdoptTarget[] {
  return projects.map((p) => ({ project: p.name, hash: p.hash })).sort((a, b) => a.project.localeCompare(b.project));
}

/** The operator's choices in the adoption dialog: `project` is an existing project's name, or `newProject` names one to create. */
export interface AdoptForm {
  project: string;
  newProject: string;
  service: string;
}

export const NEW_PROJECT = "";

export interface AdoptChoice {
  project: string;
  service: string;
  /** Absent when the project is new. */
  baseHash?: string;
}

/** What the form says, or the first thing wrong with it, naming the field. */
export function adoptChoice(form: AdoptForm, targets: readonly AdoptTarget[]): { ok: true; choice: AdoptChoice } | { ok: false; field: keyof AdoptForm; message: string } {
  const creating = form.project === NEW_PROJECT;
  const project = creating ? form.newProject.trim() : form.project;
  if (!NAME.test(project)) return { ok: false, field: creating ? "newProject" : "project", message: "A project's name is lowercase letters, digits, - and _, and starts with a letter or digit." };
  if (creating && targets.some((t) => t.project === project)) return { ok: false, field: "newProject", message: `A project named ${project} exists: choose it instead.` };
  if (!NAME.test(form.service)) return { ok: false, field: "service", message: "A service's name is lowercase letters, digits, - and _, and starts with a letter or digit." };
  const target = targets.find((t) => t.project === project);
  return { ok: true, choice: { project, service: form.service, ...(target ? { baseHash: target.hash } : {}) } };
}

/** Why a container is not offered for adoption, as a sentence; the agent's own reason when it gave one. */
export const notAdoptable = (o: Pick<Observed, "adoptable" | "reason">): string | undefined => (o.adoptable ? undefined : o.reason || "Keelson cannot adopt this container.");

/** What an adoption leaves to read: the problems the agent found in the file it wrote, errors first. */
export function adoptOutcome(r: Pick<AdoptResult, "project" | "service" | "env" | "issues">): { title: string; errors: number; warnings: number } {
  const errors = r.issues.filter((i) => i.severity === "error").length;
  return { title: `${r.service} added to ${r.project}`, errors, warnings: r.issues.length - errors };
}
