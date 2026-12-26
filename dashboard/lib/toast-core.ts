import { startedText, type Handoff } from "@/lib/handoff-core";
import { deploymentHref } from "@/lib/nav-core";

/** A toast that answers: what happened, and a link to the thing that was created. */
export interface OutcomeToast {
  title: string;
  description?: string;
  action: { label: string; href: string };
  /** Milliseconds on screen; Infinity stays until dismissed. */
  duration: number;
}

/** Long enough to read, decide and click. */
export const ACTION_TOAST_MS = 15_000;

export type DeployKind = "deploy" | "rollback" | "promotion";

const TITLE: Record<DeployKind, (service: string) => string> = {
  deploy: (service) => `Deploying ${service}`,
  rollback: (service) => `Rolling back ${service}`,
  promotion: (service) => `Promoting ${service}`,
};

/** After a Deploy, a Roll back or a Promote was accepted: which versions (tags or short digests), and a link to its log. */
export function deploymentToast(kind: DeployKind, o: { deploymentId: string; service: string; from?: string; to: string }): OutcomeToast {
  return {
    title: TITLE[kind](o.service),
    description: o.from ? `${o.from} → ${o.to}` : o.to,
    action: { label: "View log", href: deploymentHref(o.deploymentId) },
    duration: ACTION_TOAST_MS,
  };
}

/**
 * After a commit of a service that builds on another server was handed to its builder: no deployment of the serving server
 * exists yet, so the toast says what is happening (a build, or its turn to come) and links to the builder's deployment when
 * there is one, else to the handoff itself.
 */
export function handoffToast(h: Handoff): OutcomeToast {
  return {
    title: h.status === "waiting" ? `${h.sha.slice(0, 7)} is next` : startedText(h),
    description: h.status === "waiting" ? `Built on ${h.builder.name} when the build in progress is over` : `${h.serving.name} keeps serving what it serves until the image is ready`,
    action: h.builder.deployment_id ? { label: "View build", href: deploymentHref(h.builder.deployment_id, h.builder.id) } : { label: "Follow it", href: deploymentHref(h.id) },
    duration: ACTION_TOAST_MS,
  };
}

/** A thing named in a toast: no trailing period, no surrounding whitespace. */
function thing(name: string): string {
  return name.trim().replace(/[.\s]+$/, "");
}

type Verb = "saved" | "added" | "removed" | "deleted" | "restored" | "updated" | "created" | "copied" | "revoked" | "unlocked";

const PAST: Record<Verb, string> = {
  saved: "Saved",
  added: "Added",
  removed: "Removed",
  deleted: "Deleted",
  restored: "Restored",
  updated: "Updated",
  created: "Created",
  copied: "Copied",
  revoked: "Revoked",
  unlocked: "Unlocked",
};

const BARE: Record<Verb, string> = {
  saved: "save",
  added: "add",
  removed: "remove",
  deleted: "delete",
  restored: "restore",
  updated: "update",
  created: "create",
  copied: "copy",
  revoked: "revoke",
  unlocked: "unlock",
};

/**
 * The one template of outcome toasts: "<Verb> <thing>" for success, "Could not <verb> <thing>" for a failure that happened
 * outside the surface the operator is looking at. Sentence case, no trailing period.
 */
export const toastCopy = {
  done: (verb: Verb, name: string): string => `${PAST[verb]} ${thing(name)}`,
  failed: (verb: Verb, name: string): string => `Could not ${BARE[verb]} ${thing(name)}`,
  saved: (name: string): string => `Saved ${thing(name)}`,
  added: (name: string): string => `Added ${thing(name)}`,
  removed: (name: string): string => `Removed ${thing(name)}`,
  deleted: (name: string): string => `Deleted ${thing(name)}`,
  restored: (name: string): string => `Restored ${thing(name)}`,
  updated: (name: string): string => `Updated ${thing(name)}`,
  created: (name: string): string => `Created ${thing(name)}`,
  revoked: (name: string): string => `Revoked ${thing(name)}`,
  copied: (name: string): string => `Copied ${thing(name)}`,
} as const;
