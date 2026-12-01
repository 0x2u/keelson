import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_ACTIONS, DASHBOARD_EVENTS, auditOutcome, auditTarget, dashboardAuditHref, describeAgentAudit, describeDashboardAudit } from "@/lib/audit-core";

const root = join(__dirname, "..");
const agentSource = (file: string) => readFileSync(join(root, "..", "agent", "internal", file), "utf8");

/** Every .ts/.tsx file of the dashboard's own code (not tests, not generated). */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [readFileSync(path, "utf8")] : [];
  });
}

const entry = (action: string, path: string, status = 200, detail?: string) => ({ action, path, status, detail });

describe("describeAgentAudit", () => {
  it("says what was done to what, in a sentence", () => {
    expect(describeAgentAudit(entry("deploy", "/v2/services/shop/web@production/deployments", 200, "shop/web@production v2"), "s1")).toMatchObject({
      sentence: "Deployed shop/web",
      kind: "deployment",
      label: "Deployment",
      known: true,
    });
    expect(describeAgentAudit(entry("rollback", "/v2/services/shop/web@staging/rollback", 200), "s1").sentence).toBe("Rolled back shop/web@staging");
    expect(describeAgentAudit(entry("job.run", "/v2/services/shop/nightly@production/runs"), "s1")).toMatchObject({ sentence: "Ran job shop/nightly", kind: "job" });
    expect(describeAgentAudit(entry("database.restore", "/v2/services/shop/db@production/restore", 202), "s1")).toMatchObject({ sentence: "Restored shop/db", kind: "backup" });
  });
  it("words a refusal, and never lets a status hide behind the sentence", () => {
    const line = describeAgentAudit(entry("deploy", "/v2/services/shop/web@production/deployments", 409), "s1");
    expect(line.sentence).toBe("Could not deploy shop/web");
    expect(line.outcome).toEqual({ ok: false, label: "Not applied", tone: "warning" });
  });
  it("makes a code nobody named readable", () => {
    expect(describeAgentAudit(entry("new.thing", "/v2/x", 200), "s1")).toMatchObject({ label: "New thing", sentence: "New thing", known: false });
    expect(describeAgentAudit(entry("new.thing", "/v2/x", 500), "s1").sentence).toBe("New thing (failed)");
  });
  it("gives an enrolment its own outcome and no target", () => {
    expect(describeAgentAudit(entry("enroll", "/v2/enroll", 200, "code a1b2 redeemed"), "s1")).toMatchObject({ sentence: "Enrolled a dashboard with this agent", target: { text: "", note: "redeemed" } });
  });
});

describe("auditOutcome", () => {
  it("maps statuses to a label and a tone", () => {
    expect(auditOutcome(202)).toMatchObject({ ok: true });
    expect(auditOutcome(403)).toMatchObject({ ok: false, label: "Refused", tone: "danger" });
    expect(auditOutcome(400)).toMatchObject({ label: "Rejected" });
    expect(auditOutcome(500)).toMatchObject({ label: "Failed", tone: "danger" });
  });
});

describe("auditTarget", () => {
  it("reads a service from its reference, and links it", () => {
    expect(auditTarget({ action: "deploy", path: "/v2/services/shop/web@staging/deployments", detail: "shop/web@staging: v3" }, "s1")).toEqual({
      text: "shop/web@staging",
      href: "/projects/shop/services/web?env=staging",
      note: "v3",
      project: "shop",
      service: "web",
      env: "staging",
    });
  });
  it("reads a deployment from its path and the service from the detail", () => {
    expect(auditTarget({ action: "deployment.approve", path: "/v2/deployments/d1/approve", detail: "d1: looks fine" }, "s1")).toMatchObject({ text: "deployment d1", note: "looks fine" });
    expect(auditTarget({ action: "deployment.retry", path: "/v2/deployments/d1/retry", detail: "shop/web@staging d1" }, "s1")).toMatchObject({ project: "shop", service: "web", env: "staging" });
  });
  it("names a project, and does not link one that was deleted", () => {
    expect(auditTarget({ action: "project.save", path: "/v2/projects/shop/config" }, "s1")).toMatchObject({ text: "shop", project: "shop" });
    expect(auditTarget({ action: "project.delete", path: "/v2/projects/shop" }, "s1").href).toBeUndefined();
  });
  it("names a preview environment by the detail", () => {
    expect(auditTarget({ action: "preview.deploy", path: "/v2/projects/shop/environments/12", detail: "shop/@pr-12" }, "s1")).toMatchObject({ text: "shop@pr-12", env: "pr-12" });
  });
  it("takes the scope of secrets and the container of an adoption", () => {
    expect(auditTarget({ action: "secrets.set", path: "/v2/secrets", detail: "project:shop" }, "s1")).toMatchObject({ text: "project:shop", project: "shop" });
    expect(auditTarget({ action: "observed.adopt", path: "/v2/server/observed/web-1/adopt", detail: "web-1 -> shop/web@production" }, "s1")).toMatchObject({ text: "web-1", service: "web", href: "/servers/s1/observed" });
  });
});

describe("the agent's action codes", () => {
  it("has a sentence for each action the agent records", () => {
    const codes = new Set([...agentSource("api/audit.go").matchAll(/:\s+"([a-z_.]+)",?\s*(?:\/\/.*)?$/gm)].map((m) => m[1]));
    codes.add("enroll");
    for (const m of agentSource("api/audit.go").matchAll(/"(secrets\.unset)"/g)) codes.add(m[1]);
    expect(codes.size).toBeGreaterThanOrEqual(30);
    for (const code of codes) expect(AGENT_ACTIONS, code).toHaveProperty([code]);
  });
});

describe("every event code the dashboard records", () => {
  it("has a sentence for each, found by reading the dashboard's source", () => {
    const codes = new Set<string>();
    for (const text of sources(join(root, "app")).concat(sources(join(root, "lib")))) {
      for (const m of text.matchAll(/\b(?:audit|record|deps\.audit)\(\s*"([a-z_]+)"/g)) codes.add(m[1]);
    }
    expect([...codes]).toEqual(expect.arrayContaining(["login", "login_failed", "api_token_created", "server_enrol"]));
    for (const code of codes) {
      expect(DASHBOARD_EVENTS, code).toHaveProperty([code]);
      const line = describeDashboardAudit({ event: code, detail: null });
      expect(line.known, code).toBe(true);
      expect(line.sentence, code).not.toMatch(/[a-z]+_[a-z]+/);
    }
  });
});

describe("describeDashboardAudit", () => {
  const d = (event: string, detail: string | null = null) => describeDashboardAudit({ event, detail });

  it("writes sign-ins and token changes as sentences", () => {
    expect(d("login", "password+totp")).toMatchObject({ sentence: "Signed in (password + totp)", kind: "security", feed: true });
    expect(d("login_failed", "wrong password")).toMatchObject({ sentence: "A sign-in failed (wrong password)", tone: "danger" });
    expect(d("api_token_created", "ci").sentence).toBe("Created API token ci");
  });
  it("lists a failed operation, and an accepted one only when no agent says it too", () => {
    expect(d("deployment_deploy", "prod: shop/web@staging").feed).toBe(false);
    expect(d("deployment_deploy_failed", "prod: shop/web@staging (busy: another deployment is running)")).toMatchObject({
      feed: true,
      tone: "danger",
      sentence: "Could not deploy shop/web@staging on prod: another deployment is running",
    });
    expect(d("connection_create", "ops").feed).toBe(true);
  });
  it("keeps sign-outs out of the feed", () => {
    expect(d("logout").feed).toBe(false);
  });
  it("makes an unknown code readable and never lists it", () => {
    expect(d("new_thing_happened", "x")).toMatchObject({ label: "New thing happened", sentence: "New thing happened: x", known: false, feed: false });
  });
});

describe("dashboardAuditHref", () => {
  it("points at the settings page that can look into the event", () => {
    expect(dashboardAuditHref("api_token_created")).toBe("/settings/api-tokens");
    expect(dashboardAuditHref("connection_push")).toBe("/settings/connections");
    expect(dashboardAuditHref("login")).toBe("/settings/security");
    expect(dashboardAuditHref("server_enrol")).toBe("/servers");
    expect(dashboardAuditHref("project_delete")).toBeUndefined();
  });
});
