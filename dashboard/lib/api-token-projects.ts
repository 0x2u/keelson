import type { ApiToken } from "@/lib/api-tokens-core";
import type { Call, Route } from "@/lib/api-v1-core";
import { parseRef } from "@/lib/api-v1-core";

// What a token limited to some projects may call. Everything is closed but what is known to be about one project, so that a
// route added later is refused to such a token until it is placed here (tests/api-token-projects.test.ts lists them all).

/** How a route says which project it is about; `closed` for one that is about the server, or that no such token may call. */
export type Reach = "project" | "ref" | "deployment" | "handoff" | "deployments" | "filtered" | "closed";

export function reachOf(route: Pick<Route, "on" | "pattern">): Reach {
  // These answer with what the token may see, project by project (lib/api-v1-fleet.ts).
  if (route.on === "fleet") return ["servers", "servers/{server}", "projects", "deployments", "handoffs", "handoffs/{id}"].includes(route.pattern) ? "filtered" : "closed";
  const path = route.pattern.replace(/^servers\/\{server\}\//, "");
  if (path === "projects/{project}" || path.startsWith("projects/{project}/")) return "project";
  // A clone reads another database, which its body names.
  if (path === "services/{ref}/clone") return "closed";
  if (path === "services/{ref}" || path.startsWith("services/{ref}/")) return "ref";
  if (path === "deployments") return "deployments";
  if (path.startsWith("deployments/{id}")) return "deployment";
  if (path === "handoffs/{id}/cancel") return "handoff";
  return "closed";
}

export type ProjectVerdict = { ok: true; call: Call } | { ok: false; status: 403 | 404; reason: string };

/** Where the project of a thing named by its id is looked up; undefined when there is no such thing. */
export interface ProjectLookup {
  deployment(id: string): Promise<string | undefined>;
  handoff(id: string): string | undefined;
}

const LIMITED = "this token is limited to some projects";

/** Whether a token limited to `projects` may make a call, and the call as it may be made. */
export async function projectVerdict(projects: readonly string[], route: Pick<Route, "on" | "pattern">, call: Call, lookup: ProjectLookup): Promise<ProjectVerdict> {
  const about = (project: string | undefined): ProjectVerdict =>
    project !== undefined && projects.includes(project) ? { ok: true, call } : { ok: false, status: 403, reason: "this token is not allowed on that project" };
  // An id says nothing of its project: one of another project is as unknown as one that does not exist.
  const found = (project: string | undefined): ProjectVerdict => (project !== undefined && projects.includes(project) ? { ok: true, call } : { ok: false, status: 404, reason: "not found" });
  switch (reachOf(route)) {
    case "filtered":
      return { ok: true, call };
    case "project":
      return about(call.params.project);
    case "ref":
      return about(parseRef(call.params.ref)?.project);
    case "deployment":
      return found(await lookup.deployment(call.params.id));
    case "handoff":
      return found(lookup.handoff(call.params.id));
    case "deployments": {
      const asked = call.query.getAll("project");
      if (asked.length === 1) return about(asked[0]);
      if (asked.length > 1 || projects.length !== 1) return { ok: false, status: 403, reason: `${LIMITED}: say which one with ?project=` };
      const query = new URLSearchParams(call.query);
      query.set("project", projects[0]);
      return { ok: true, call: { ...call, query } };
    }
    default:
      return { ok: false, status: 403, reason: `${LIMITED}, and this is not about one` };
  }
}

/** Whether a token may see a project. */
export const seesProject = (t: Pick<ApiToken, "projects">, project: string): boolean => t.projects === null || t.projects.includes(project);
