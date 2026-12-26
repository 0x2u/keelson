import { describe, expect, it } from "vitest";
import { endpoints } from "../../../contract/endpoints";
import { golden, goldenNames, requests } from "./golden";
import { KNOWN_EVENTS } from "@/lib/notifications-core";
import { loadShapes } from "./shape";

// What a real agent answered (contract/agent, written by scripts/capture-contract.sh) must fit the generated types of
// contract/types.ts: every field the type requires is there, the answer has no field the type does not know, a list is a
// list and never null, and an enum holds one of its values.

type Spec = { method: string; path: string; stream: boolean; rawResponse?: string };
const table = endpoints as unknown as Record<string, Spec>;

/** The endpoint of the table that serves a request ("GET /v2/projects/blog?x=1" is "GET /v2/projects/{project}"). */
const endpointOf = (request: string): string => {
  const [method, target] = request.split(" ");
  const pathname = target.split("?")[0];
  const found = Object.entries(table).filter(([, spec]) => {
    if (spec.method !== method) return false;
    const pattern = new RegExp("^" + spec.path.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\w+\}/g, "[^/]+") + "$");
    return pattern.test(pathname);
  });
  if (found.length !== 1) throw new Error(`${request} is served by ${found.length} endpoints of contract/endpoints.ts`);
  return found[0][0];
};

// The reads that are not captured, and why: each needs something the capture does not stand up.
const notCaptured: Record<string, string> = {
  "GET /v2/services/{ref}/live": "reads the live database, which the capture does not run",
  "GET /v2/services/{ref}/explore": "reads the live database, which the capture does not run",
  "GET /v2/services/{ref}/logs/past/{id}": "needs a container that a deployment replaced, and the capture deploys one version that serves (the agent's own test checks its type)",
  "GET /v2/system/images/{id}": "needs an image the scanner looked at, and the capture has no scanner (the agent's own test checks its type)",
  "GET /v2/connections/{type}/{name}/fingerprint": "needs the stored secrets of a connection",
};

describe("the captures of the agent's answers", () => {
  const shapes = loadShapes();
  const asked = requests();

  it("lists every file, and only files that are there", () => {
    expect(Object.keys(asked).sort()).toEqual(goldenNames());
  });

  it.each(Object.entries(asked))("%s (%s) fits the type of its endpoint", (name, request) => {
    const problems = shapes.check(endpointOf(request), golden(name));
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("covers every read endpoint that returns JSON and is not a stream", () => {
    const covered = new Set(Object.values(asked).map(endpointOf));
    const missing = Object.entries(table)
      .filter(([, spec]) => spec.method === "GET" && !spec.stream && !spec.rawResponse)
      .map(([key]) => key)
      .filter((key) => !covered.has(key) && !(key in notCaptured));
    expect(missing, "capture these in scripts/contract-capture.mjs, or say in notCaptured why not").toEqual([]);
  });

  it("does not list a read endpoint as not captured when it is", () => {
    const covered = new Set(Object.values(asked).map(endpointOf));
    expect(Object.keys(notCaptured).filter((key) => covered.has(key))).toEqual([]);
  });

  // An event missing here cannot be chosen, and choosing the others stops it.
  it("offers every event the agent can send", () => {
    expect(KNOWN_EVENTS.map((e) => e.value).toSorted()).toEqual(golden<{ events: string[] }>("capabilities").events.toSorted());
  });

  it("is checked by a checker that finds what is wrong", () => {
    const info = golden<Record<string, unknown>>("info");
    const [first] = Object.keys(info);
    expect(shapes.check("GET /v2/info", { ...info, [first]: undefined })).not.toEqual([]);
    expect(shapes.check("GET /v2/info", { ...info, unknown_field: 1 })).not.toEqual([]);
    const projects = golden<{ items: unknown[] }>("projects");
    expect(shapes.check("GET /v2/projects", { ...projects, items: null })).not.toEqual([]);
    const services = golden<{ items: { kind: string }[] }>("project-blog-services");
    expect(shapes.check("GET /v2/projects/{project}/services", { items: [{ ...services.items[0], kind: "bogus" }] })).not.toEqual([]);
  });
});
