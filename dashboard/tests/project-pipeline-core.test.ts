import { describe, expect, it } from "vitest";
import type { ServicePlan } from "@/contract/types";
import type { Pipeline } from "@/lib/pipeline-core";
import { servicePipeline, triggerFacts, upstreamReaches } from "@/lib/project-pipeline-core";
import { service } from "./fixtures";

const plan = (over: Partial<ServicePlan> = {}): ServicePlan => ({ line: 14, steps: [], before_build: [], before_activate: [], after_activate: [], publish: [], ...over });

const misterdoudou = service({
  service: "web",
  hosts: ["www.misterdoudou.fr"],
  version: "keelson-local/misterdoudou:c364eba8119c",
  triggers: { manual: false, push: true, push_branches: ["main"], push_paths: [], pull_request: false },
  build_on: "humand",
  plan: plan({
    image: "keelson-local/misterdoudou",
    build: { on: "humand", dockerfile: "Dockerfile.keelson", memory: "3GiB", cpus: 1, network: "host", database: false },
    before_activate: [
      { name: "backup", action: "backup", detail: "db", line: 30 },
      { name: "migrate", action: "run", detail: "the image of build · npx prisma migrate deploy", line: 31 },
    ],
    rollout: { strategy: "switch", port: "3000", health: "GET /api/health", soak: "40s", drain: "5s", canary: [], verify: [] },
  }),
});

const lastRun = {
  id: "s1",
  trigger: "Push to main",
  actor: "octocat",
  createdAt: "2026-12-04T13:00:00Z",
  jobs: [
    { key: "build", label: "Build", where: "humand", view: { tone: "success", label: "Succeeded" }, reached: true, took: "6 min 25 s", steps: [] },
    { key: "transfer", label: "Transfer", where: "humand → msdd", view: { tone: "success", label: "Succeeded" }, reached: true, took: "17 s", steps: [] },
    { key: "rollout", label: "Roll out", where: "msdd", view: { tone: "danger", label: "Rolled back" }, reached: true, took: "1 min 23 s", steps: [] },
  ],
} as unknown as Pipeline;

describe("the pipeline of a service on its project's page", () => {
  it("goes from the push to the live site, each stage as the file sets it up and as it last ran", () => {
    const p = servicePipeline(misterdoudou, { server: "msdd", source: { repo: "0x2u/misterdoudou", branch: "main", hosts: [] }, last: lastRun, lastHref: "/deployments/s1?server=m" });
    expect(p?.stages.map((s) => [s.key, s.where])).toEqual([
      ["trigger", "0x2u/misterdoudou"],
      ["build", "humand"],
      ["transfer", "humand → msdd"],
      ["rollout", "msdd"],
      ["live", undefined],
    ]);
    const [trigger, build, transfer, rollout, live] = p?.stages ?? [];
    expect(trigger.facts).toEqual(["Push to main"]);
    expect(trigger.last).toMatchObject({ text: "Push to main · octocat", href: "/deployments/s1?server=m" });
    expect(build.facts).toEqual(["Dockerfile.keelson", "3GiB · 1 CPU", "Network host"]);
    expect(build.last).toMatchObject({ took: "6 min 25 s", href: "/deployments/s1?server=m&job=build" });
    expect(transfer.last?.took).toBe("17 s");
    // The steps before the switch are the roll out's, in the file's order; the switch itself is described after them.
    expect(rollout.before.map((s) => s.name)).toEqual(["backup", "migrate"]);
    expect(rollout.facts).toEqual(["Blue/green on 3000", "Health GET /api/health", "Watched 40s"]);
    expect(rollout.last?.view?.label).toBe("Rolled back");
    expect(live.hosts).toEqual(["www.misterdoudou.fr"]);
    expect(p?.line).toBe(14);
  });

  it("ends with its runs for a job that runs the project's code, and is none for another job", () => {
    const script = service({ service: "report", kind: "job", version: "keelson-local/shop-report:abc", job: { schedule: "@daily", timezone: "UTC", action: "run", paused: false }, plan: plan({ build: { preset: "python", database: false } }) });
    const p = servicePipeline(script, { server: "vps-1", last: lastRun, lastHref: "/deployments/s1" });
    expect(p?.stages.map((s) => s.label)).toEqual(["Trigger", "Build", "Runs"]);
    expect(p?.stages[1]).toMatchObject({ facts: ["Preset python"], last: { took: "6 min 25 s" } });
    expect(p?.state.label).toBe("Not run yet");
    expect(servicePipeline({ ...script, plan: undefined }, { server: "vps-1" })).toBeUndefined();
  });

  it("pulls an image from a registry instead of building, has no transfer, and replaces a service no route targets", () => {
    const worker = service({ service: "worker", plan: plan({ image: "ghcr.io/acme/worker", rollout: { strategy: "replace", order: "stop_first", canary: [], verify: [] } }) });
    const p = servicePipeline(worker, { server: "vps-1" });
    expect(p?.stages.map((s) => s.label)).toEqual(["Trigger", "Pull", "Roll out", "Live"]);
    expect(p?.stages[1].facts).toEqual(["ghcr.io/acme/worker"]);
    expect(p?.stages[2].facts).toEqual(["Replace, stop first", "Health: the container runs"]);
    expect(p?.stages[3].facts).toEqual(["No route"]);
    // Never deployed: no stage says how it went.
    expect(p?.stages.filter((s) => s.key !== "live").every((s) => s.last === undefined)).toBe(true);
  });

  it("publishes a static site made of the source folder, and says when an approval is needed", () => {
    const site = service({ service: "site", kind: "static", gate: "manual", triggers: { manual: false, push: false, push_branches: [], push_paths: [], pull_request: false, watch: true }, plan: plan() });
    const p = servicePipeline(site, { server: "humand", source: { dir: "/var/www/site", hosts: [] } });
    expect(p?.stages.map((s) => [s.key, s.facts])).toEqual([
      ["trigger", ["Files change in /var/www/site"]],
      ["build", ["The source folder as it is"]],
      ["rollout", ["Waits for an approval", "Served by the proxy"]],
      ["live", ["No route"]],
    ]);
  });

  it("still shows the stages a service view tells, from an agent that gives no plan", () => {
    const old = service({ build_on: "humand", hosts: ["shop.example"], plan: undefined });
    const p = servicePipeline(old, { server: "msdd" });
    expect(p?.stages.map((s) => [s.key, s.where, s.facts])).toEqual([
      ["trigger", undefined, ["On demand"]],
      ["build", "humand", []],
      ["transfer", "humand → msdd", ["Through the dashboard", "SHA-256 checked on arrival"]],
      ["rollout", "msdd", []],
      ["live", undefined, []],
    ]);
    expect(p?.line).toBeUndefined();
  });

  it("serves the hosts of a route whose upstream is a port the service publishes", () => {
    const api = service({ service: "api", hosts: [], plan: plan({ rollout: { strategy: "replace", canary: [], verify: [], published: ["127.0.0.1:3140:3140"] } }) });
    const route = { env: "production", hosts: ["api.shop.example"], to: [], paths: [], upstream: "http://127.0.0.1:3140", headers: {}, allow: [] };
    const p = servicePipeline(api, { server: "builder", routes: [route, { ...route, env: "staging", hosts: ["s.example"] }] });
    expect(p?.stages.at(-1)).toMatchObject({ key: "live", hosts: ["api.shop.example"], facts: [] });
    // It is not routed by name: its roll out stays a replace.
    expect(p?.routed).toBe(false);
  });

  it("is none for a job or a database, which the page lists apart", () => {
    expect(servicePipeline(service({ kind: "job" }), { server: "vps-1" })).toBeUndefined();
  });
});

describe("what starts a deployment", () => {
  it("names each trigger, and says on demand when there is none", () => {
    expect(triggerFacts({ manual: false, push: true, push_branches: [], push_paths: ["web/**"], tag: "v*", pull_request: true }, { branch: "master", hosts: [] })).toEqual(["Push to master, in web/**", "Tag v*", "A pull request opens a preview"]);
    expect(triggerFacts({ manual: true, push: false, push_branches: [], push_paths: [], pull_request: false }, undefined)).toEqual(["On demand"]);
  });
});

describe("whether an upstream is a port a service publishes", () => {
  it("matches the port on the address it listens on, the loopback answering for every address", () => {
    expect(upstreamReaches("http://127.0.0.1:3140", ["127.0.0.1:3140:3140"])).toBe(true);
    expect(upstreamReaches("http://localhost:3140/", ["3140:80"])).toBe(true);
    expect(upstreamReaches("http://127.0.0.1:3141", ["127.0.0.1:3140:3140"])).toBe(false);
    expect(upstreamReaches("http://10.0.0.5:3140", ["127.0.0.1:3140:3140/tcp"])).toBe(false);
    expect(upstreamReaches("http://10.0.0.5:3140", ["10.0.0.5:3140:3140"])).toBe(true);
    expect(upstreamReaches("https://backend.example", ["127.0.0.1:443:443"])).toBe(false);
  });
});
