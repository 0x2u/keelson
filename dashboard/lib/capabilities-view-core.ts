import type { Capabilities, Capability, CapabilityFamily, CapabilityState, ConnectionScope } from "@/contract/types";
import { eventLabel } from "@/lib/notifications-core";

// The registry the agent publishes (GET /v2/capabilities) as the Capabilities page shows it: by family, with what is active and
// what is planned. A planned (reserved) entry is the schema keeping a name that the loader still refuses: it is shown, greyed,
// never hidden and never offered as if it worked. Pure: the page loads the registry, this arranges it.

/** The families in the order of the registry (the order of the contract's type), each with its label and what it is for. */
export const FAMILIES: { family: CapabilityFamily; label: string; about: string }[] = [
  { family: "kind", label: "Service kinds", about: "What a service can be." },
  { family: "probe", label: "Health probes", about: "How a service is checked." },
  { family: "trigger", label: "Triggers", about: "What starts a deployment." },
  { family: "step", label: "Steps", about: "What a deployment recipe can do." },
  { family: "publish_target", label: "Publish targets", about: "Where a built version goes." },
  { family: "source_provider", label: "Source providers", about: "Where the code comes from." },
  { family: "engine", label: "Engines", about: "What runs the services." },
  { family: "route_feature", label: "Route features", about: "What a route of the proxy can do." },
  { family: "runtime", label: "Runtimes", about: "The kinds of target a server can drive." },
  { family: "field", label: "Reserved fields", about: "Keys of the files that the schema keeps for later." },
];

export interface CapabilityEntry {
  name: string;
  summary: string;
  state: CapabilityState;
  /** "Active" for an implemented entry, "Planned" for a reserved one. */
  label: "Active" | "Planned";
  active: boolean;
}

export interface FamilyGroup {
  family: string;
  label: string;
  about: string;
  entries: CapabilityEntry[];
  active: number;
  planned: number;
}

function entryOf(c: Capability): CapabilityEntry {
  const active = c.state === "I";
  return { name: c.name, summary: c.summary, state: c.state, label: active ? "Active" : "Planned", active };
}

/**
 * Every family, in the registry's order, each with its entries in the order the agent lists them. A family with no entry is
 * still there (the page says it has none); a family this dashboard does not know, because the agent is newer, follows the
 * known ones in the order it appears.
 */
export function familyGroups(caps: Pick<Capabilities, "capabilities">): FamilyGroup[] {
  const known = new Set<string>(FAMILIES.map((f) => f.family));
  const unknown = [...new Set(caps.capabilities.map((c) => c.family as string).filter((f) => !known.has(f)))];
  const heads = [...FAMILIES.map(({ family, label, about }) => ({ family: family as string, label, about })), ...unknown.map((family) => ({ family, label: family, about: "A family this dashboard does not know yet." }))];
  return heads.map((head) => {
    const entries = caps.capabilities.filter((c) => c.family === head.family).map(entryOf);
    const active = entries.filter((e) => e.active).length;
    return { ...head, entries, active, planned: entries.length - active };
  });
}

/** How many entries of the whole registry are active and how many are planned. */
export function capabilityCounts(groups: readonly FamilyGroup[]): { active: number; planned: number } {
  return { active: groups.reduce((n, g) => n + g.active, 0), planned: groups.reduce((n, g) => n + g.planned, 0) };
}

export const SCOPE_LABELS: Record<ConnectionScope, string> = {
  agent: "Sent to the servers",
  dashboard: "Used by the dashboard only",
};

export interface ConnectionTypeRow {
  name: string;
  summary: string;
  scope: ConnectionScope;
  scopeLabel: string;
  slots: string[];
}

export function connectionTypeRows(caps: Pick<Capabilities, "connection_types">): ConnectionTypeRow[] {
  return caps.connection_types.map((t) => ({ name: t.name, summary: t.summary, scope: t.scope, scopeLabel: SCOPE_LABELS[t.scope] ?? t.scope, slots: t.slots }));
}

/** The events a notification channel can be told about, with the sentence the forms use for each. */
export function eventRows(caps: Pick<Capabilities, "events">): { value: string; label: string }[] {
  return caps.events.map((value) => ({ value, label: eventLabel(value) }));
}
