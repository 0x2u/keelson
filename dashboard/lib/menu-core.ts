import type { Ref } from "@/contract/types";
import { parseRef } from "@/lib/agent-core";
import { activeProjectName, activeServerId } from "@/lib/nav-core";

// What a right click is about, on any page: the thing the address under the pointer leads to. Pure, for the browser and the
// route that answers for it.

export type Thing =
  | { kind: "service"; ref: Omit<Ref, "env"> & { env?: string }; server?: string }
  | { kind: "deployment"; id: string }
  | { kind: "project"; project: string }
  | { kind: "server"; server: string };

const decoded = (value: string): string | null => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

/** The thing a path of this dashboard is about: a page under a project or a server is about that one. Null for the lists and the settings. */
export function thingOf(href: string): Thing | null {
  const [path, rest = ""] = href.split("#", 1)[0].split("?", 2);
  const query = new URLSearchParams(rest);
  const [, top, id, tab, name] = path.split("/");
  if (top === "deployments" && id) {
    const deployment = decoded(id);
    return deployment === null ? null : { kind: "deployment", id: deployment };
  }
  const project = activeProjectName(path);
  if (project !== null) {
    const service = tab === "services" && name ? decoded(name) : null;
    if (service === null) return { kind: "project", project };
    const env = query.get("env");
    const server = query.get("server");
    return { kind: "service", ref: { project, service, ...(env ? { env } : {}) }, ...(server ? { server } : {}) };
  }
  const server = activeServerId(path);
  if (server === null) return null;
  const ref = (tab === "jobs" || tab === "databases") && name ? parseRef(decoded(name) ?? "") : undefined;
  return ref ? { kind: "service", ref, server } : { kind: "server", server };
}
