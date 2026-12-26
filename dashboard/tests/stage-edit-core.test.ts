import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import {
  buildForm,
  buildOps,
  describeOps,
  joinWords,
  newStep,
  rolloutErrors,
  rolloutForm,
  rolloutOps,
  serviceSource,
  splitWords,
  stepErrors,
  triggerErrors,
  triggerForm,
  triggerOps,
  type ServiceSource,
} from "@/lib/stage-edit-core";

const FILE = `
schema: 2
project: shop
source: {dir: /srv/shop}
routes:
  - {host: shop.example, to: web}
environments:
  production: {server: vps}
  staging:
    server: vps
    on: {push: {branches: [develop]}}
    services:
      web: {run: {soak: 5s}}
services:
  web:
    kind: container
    image: keelson-local/shop
    # built here
    build: {dockerfile: Dockerfile.keelson, memory: 3g, timeout: 30m}
    on:
      push: {branches: [main]}
      tag: "v*"
    run:
      port: 3000
      health: {path: /api/health}
    before_activate:
      - {name: backup, backup: db}
      - name: migrate
        run: {use: build, command: [npx, prisma, migrate, deploy]}
        timeout: 5m
  site:
    kind: static
    from: ["**"]
  db:
    kind: database
    engine: postgres
`;

const doc = parseDocument(FILE).toJS();
const source = (service: string, env = "production", kind: ServiceSource["kind"] = "container") => serviceSource(doc, service, env, kind, true) as ServiceSource;

describe("the triggers form", () => {
  it("edits the push of the service where it is written, and keeps the triggers it does not show", () => {
    const s = source("web");
    const form = triggerForm(s);
    expect(form).toMatchObject({ scope: "service", draft: { push: true, branches: ["main"], gate: false }, others: ["Tag v*"] });
    expect(triggerOps(s, form.draft, { ...form.draft, branches: ["main", "release"] })).toEqual([{ op: "set", path: ["services", "web", "on", "push"], value: { branches: ["main", "release"] } }]);
    expect(triggerOps(s, form.draft, form.draft)).toEqual([]);
  });

  it("edits the environment's triggers when the environment has its own, since they are the ones that apply", () => {
    const s = source("web", "staging");
    const form = triggerForm(s);
    expect(form).toMatchObject({ scope: "environment", draft: { branches: ["develop"] } });
    expect(triggerOps(s, form.draft, { ...form.draft, paths: ["web/**"] })).toEqual([{ op: "set", path: ["environments", "staging", "on", "push"], value: { branches: ["develop"], paths: ["web/**"] } }]);
  });

  it("removes the whole `on` when nothing is left to start a deployment, and writes one where there was none", () => {
    const s = source("web", "staging");
    const form = triggerForm(s);
    expect(triggerOps(s, form.draft, { ...form.draft, push: false })).toEqual([{ op: "delete", path: ["environments", "staging", "on"] }]);
    const site = source("site", "production", "static");
    const strict: ServiceSource = { ...s, env: "production", envRaw: undefined, raw: { ...s.raw, gate: "manual", approvals: 2, self_approval: false } };
    const f3 = triggerForm(strict);
    expect(f3.draft).toMatchObject({ gate: true, approvals: "2", selfApproval: false });
    expect(triggerOps(strict, f3.draft, { ...f3.draft, approvals: "3" })).toEqual([{ op: "set", path: ["services", "web", "approvals"], value: 3 }]);
    // Without the gate, the other two would have the file refused.
    expect(triggerOps(strict, f3.draft, { ...f3.draft, gate: false }).map((o) => [o.op, o.path[2]])).toEqual([["delete", "gate"], ["delete", "approvals"], ["delete", "self_approval"]]);
    for (const approvals of ["0", "11", "", "two"]) expect(triggerErrors({ ...f3.draft, approvals })).toHaveProperty("approvals");
    const f2 = triggerForm(site);
    expect(f2.canWatch).toBe(true);
    expect(triggerOps(site, f2.draft, { ...f2.draft, watch: true, gate: true })).toEqual([
      { op: "set", path: ["services", "site", "on"], value: { watch: true } },
      { op: "set", path: ["services", "site", "gate"], value: "manual" },
    ]);
  });
});

describe("the image updates of a service", () => {
  const web = (on?: unknown): ServiceSource => ({ service: "web", env: "production", kind: "container", raw: { kind: "container", image: "nginx:1.29.3", ...(on ? { on } : {}) }, databases: [], routed: true, imageUpdates: true });

  it("is offered to a container of a registry only, by an agent that can", () => {
    expect(triggerForm(web()).canUpdate).toBe(true);
    expect(triggerForm(source("web")).canUpdate).toBe(false);
    expect(triggerForm({ ...web(), imageUpdates: false }).canUpdate).toBe(false);
    // What the file already says stays editable whatever the agent told.
    expect(triggerForm({ ...web({ image_update: { policy: "patch" } }), imageUpdates: false }).canUpdate).toBe(true);
  });

  it("writes the policy with only what was given, and leaves the other triggers alone", () => {
    const s = web({ push: { branches: ["main"] } });
    const { draft } = triggerForm(s);
    expect(triggerOps(s, draft, { ...draft, imagePolicy: "patch", windowDays: ["sun", "sat"], windowFrom: "03:00", windowTo: "05:00", timezone: " Europe/Paris " })).toEqual([
      { op: "set", path: ["services", "web", "on", "image_update"], value: { policy: "patch", window: { days: ["sat", "sun"], from: "03:00", to: "05:00", timezone: "Europe/Paris" } } },
    ]);
  });

  it("does not rewrite a policy the form did not touch, and removes one turned off", () => {
    const s = web({ image_update: { policy: "minor", min_age: "48h" } });
    const { draft } = triggerForm(s);
    expect(draft).toMatchObject({ imagePolicy: "minor", minAge: "48h", windowDays: [] });
    expect(triggerOps(s, draft, { ...draft, gate: true })).toEqual([{ op: "set", path: ["services", "web", "gate"], value: "manual" }]);
    expect(triggerOps(s, draft, { ...draft, imagePolicy: "" })).toEqual([{ op: "delete", path: ["services", "web", "on"] }]);
  });

  it("says at the field what the agent would refuse", () => {
    const { draft } = triggerForm(web({ image_update: { policy: "patch" } }));
    expect(triggerErrors({ ...draft, windowFrom: "3h" })).toHaveProperty("window");
    expect(triggerErrors({ ...draft, windowFrom: "03:00", windowTo: "03:00" })).toHaveProperty("window");
    expect(triggerErrors({ ...draft, timezone: "Paris", minAge: "2 days" })).toMatchObject({ timezone: expect.any(String), minAge: expect.any(String) });
    expect(triggerErrors({ ...draft, windowFrom: "23:00", windowTo: "01:00", timezone: "Europe/Paris", minAge: "48h" })).toEqual({});
    expect(triggerErrors({ ...draft, imagePolicy: "", windowFrom: "3h" })).toEqual({});
  });
});

describe("the build form", () => {
  it("writes the keys that changed in the build block, removes an emptied one, and leaves the others alone", () => {
    const s = source("web");
    const form = buildForm(s);
    expect(form.draft).toMatchObject({ dockerfile: "Dockerfile.keelson", memory: "3g", timeout: "30m" });
    expect(buildOps(s, form, form.draft, { ...form.draft, memory: "4g", timeout: "", cpus: "1.5" })).toEqual([
      { op: "set", path: ["services", "web", "build", "memory"], value: "4g" },
      { op: "delete", path: ["services", "web", "build", "timeout"] },
      { op: "set", path: ["services", "web", "build", "cpus"], value: 1.5 },
    ]);
  });
});

describe("the roll out form", () => {
  it("sets a soak where the run block lacks one, and drops a health block that only held the path", () => {
    const s = source("web");
    const form = rolloutForm(s);
    expect(form).toMatchObject({ container: true, healthEditable: true, draft: { health: "/api/health", soak: "" } });
    expect(rolloutOps(s, form, form.draft, { ...form.draft, soak: "2m", health: "" })).toEqual([
      { op: "set", path: ["services", "web", "run", "soak"], value: "2m" },
      { op: "delete", path: ["services", "web", "run", "health"] },
    ]);
  });

  it("reorders, adds and removes steps, keeping what the form does not show (a step's time limit)", () => {
    const s = source("web");
    const form = rolloutForm(s);
    const [backup, migrate] = form.draft.steps.before_activate ?? [];
    expect(migrate).toMatchObject({ kind: "run", use: "build", command: "npx prisma migrate deploy" });
    const warm = { ...newStep("n1", "http"), name: "warm", url: "https://shop.example/api/warm" };
    const ops = rolloutOps(s, form, form.draft, { ...form.draft, steps: { ...form.draft.steps, before_activate: [migrate, backup], after_activate: [warm] } });
    expect(ops).toEqual([
      {
        op: "set",
        path: ["services", "web", "before_activate"],
        value: [
          { name: "migrate", run: { use: "build", command: ["npx", "prisma", "migrate", "deploy"] }, timeout: "5m" },
          { name: "backup", backup: "db" },
        ],
      },
      { op: "set", path: ["services", "web", "after_activate"], value: [{ name: "warm", http: { url: "https://shop.example/api/warm" } }] },
    ]);
    expect(rolloutOps(s, form, form.draft, { ...form.draft, steps: { ...form.draft.steps, before_activate: [] } })).toEqual([{ op: "delete", path: ["services", "web", "before_activate"] }]);
    expect(describeOps(s, ops)).toEqual(["Set before_activate to 2 steps", "Set after_activate to 1 step"]);
  });

  it("sets what an image is refused for, and keeps what was accepted when it is turned off", () => {
    const rollout = (run: Record<string, unknown>, block: "" | "critical" | "high") => {
      const s = serviceSource({ services: { web: { kind: "container", run } } }, "web", "production", "container", true)!;
      const form = rolloutForm(s);
      return rolloutOps(s, form, form.draft, { ...form.draft, block });
    };
    const path = ["services", "web", "run", "vulnerabilities"];
    expect(rollout({}, "critical")).toEqual([{ op: "set", path: [...path, "block"], value: "critical" }]);
    expect(rollout({ vulnerabilities: { block: "critical", on_error: "allow" } }, "")).toEqual([{ op: "delete", path }]);
    expect(rollout({ vulnerabilities: { block: "high", ignore: [{ id: "CVE-1", reason: "x" }] } }, "")).toEqual([{ op: "delete", path: [...path, "block"] }]);
  });

  it("sets how many containers run it, on the service, and how the visitors are shared", () => {
    const at = (raw: Record<string, unknown>) => serviceSource({ services: { web: { kind: "container", ...raw } } }, "web", "production", "container", true)!;
    const plain = at({ run: { port: 3000 } });
    const form = rolloutForm(plain);
    expect(form.draft).toMatchObject({ replicas: "", balance: "" });
    expect(rolloutOps(plain, form, form.draft, { ...form.draft, replicas: "3", balance: "sticky" })).toEqual([
      { op: "set", path: ["services", "web", "replicas"], value: 3 },
      { op: "set", path: ["services", "web", "run", "balance"], value: "sticky" },
    ]);
    const three = at({ replicas: 3, run: { balance: "sticky" } });
    const draft = rolloutForm(three).draft;
    expect(draft).toMatchObject({ replicas: "3", balance: "sticky" });
    for (const one of ["", "1"]) expect(rolloutOps(three, rolloutForm(three), draft, { ...draft, replicas: one })).toEqual([{ op: "delete", path: ["services", "web", "replicas"] }]);
    expect(rolloutErrors(draft)).toEqual({});
    for (const bad of ["0", "21", "2.5", "two", "-1"]) expect(rolloutErrors({ ...draft, replicas: bad }), bad).toHaveProperty("replicas");
    expect(rolloutErrors({ ...draft, order: "stop_first" })).toHaveProperty("replicas");
  });

  it("says what a step lacks before it is sent", () => {
    expect(stepErrors(newStep("a", "run"))).toHaveProperty("image");
    expect(stepErrors({ ...newStep("b", "http"), url: "shop.example" })).toHaveProperty("url");
    expect(stepErrors({ ...newStep("c", "backup"), database: "db" })).toEqual({});
  });
});

describe("a service its environment patches", () => {
  it("is found with the keys the environment changes", () => {
    expect(source("web", "staging").envRaw?.services).toEqual({ web: { run: { soak: "5s" } } });
    expect(source("web", "staging").databases).toEqual(["db"]);
    expect(serviceSource(doc, "nope", "production", "container", false)).toBeUndefined();
  });
});

describe("the words of a command", () => {
  it("splits on spaces, keeps quoted spaces, and joins back to the same words", () => {
    const words = splitWords(`sh -c 'echo "a b"' ""`);
    expect(words).toEqual(["sh", "-c", 'echo "a b"', ""]);
    expect(splitWords(joinWords(words))).toEqual(words);
  });
});
