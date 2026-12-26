import type { AttentionItem } from "@/lib/attention-core";
import { consoleAlarms, consoleUnits, type Alarm, type Unit } from "@/lib/console-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import type { Thing } from "@/lib/menu-core";
import { serverRows, type ServerRow } from "@/lib/servers-view-core";

/** What the menu of a thing is drawn from. */
export type MenuData = { kind: "unit"; unit: Unit; alarms: Alarm[] } | { kind: "server"; row: ServerRow; alarms: Alarm[] } | { kind: "project"; project: string };

/** The service of a thing among those shown: on the server it names, else the first that has it, production before the rest. */
function unitFor(units: readonly Unit[], thing: Extract<Thing, { kind: "service" }>): Unit | undefined {
  const { ref, server } = thing;
  const same = units.filter((u) => u.ref.project === ref.project && u.ref.service === ref.service && (server === undefined || u.serverId === server));
  return ref.env === undefined ? (same.find((u) => u.ref.env === "production") ?? same[0]) : same.find((u) => u.ref.env === ref.env);
}

/** What is known of a thing; null when the account does not see it, or it is gone. A service that is not there leaves its project. */
export function menuData(thing: Thing, snapshots: readonly ServerSnapshot[], items: readonly AttentionItem[], githubConnected: boolean, bundledVersion: string | null): MenuData | null {
  if (thing.kind === "server") {
    const snap = snapshots.find((s) => s.server.id === thing.server);
    if (!snap) return null;
    return { kind: "server", row: serverRows([snap], items, bundledVersion)[0], alarms: consoleAlarms(items.filter((i) => i.server.id === thing.server), consoleUnits([snap], items, githubConnected)).filter((a) => a.unit === undefined) };
  }
  let about = thing;
  if (about.kind === "deployment") {
    const { id } = about;
    const holder = snapshots.find((s) => s.deployments.some((d) => d.id === id));
    const found = holder?.deployments.find((d) => d.id === id);
    if (!holder || !found) return null;
    about = { kind: "service", ref: { project: found.project, service: found.service, env: found.env }, server: holder.server.id };
  }
  const { project } = about.kind === "project" ? about : about.ref;
  const having = snapshots.filter((s) => s.projects.some((p) => p.name === project));
  if (having.length === 0) return null;
  if (about.kind === "service") {
    const units = consoleUnits(having, items, githubConnected);
    // A deployment on a server that only builds is of a service another one runs.
    const unit = unitFor(units, about) ?? unitFor(units, { ...about, server: undefined });
    if (unit) return { kind: "unit", unit, alarms: consoleAlarms(items, units).filter((a) => a.unit === unit.key) };
  }
  return { kind: "project", project };
}
