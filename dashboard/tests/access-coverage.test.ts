import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Who may use what, in one place to review. A page, an action or a route that says nothing of a role is an admin's: this list
 * is of everything that was opened to less, with how. Opening one more fails here until it is written down.
 */

const APP = path.resolve(__dirname, "../app");
const read = (f: string) => readFileSync(path.join(APP, f), "utf8");
const files = (test: RegExp) => readdirSync(APP, { recursive: true, encoding: "utf8" }).filter((f) => test.test(f)).sort();

const OWN = "read any";
const NEED = /requireSession\(([^;]*)\);/;

function needOf(call: string): string | null {
  if (call.trim() === "" || /^\{ allowSetupSession: \w+ \}$/.test(call.trim())) return null;
  if (/\bOWN(_NEED)?\b/.test(call)) return OWN;
  const role = /role: "(\w+)"/.exec(call)?.[1];
  const project = /ANY_PROJECT/.test(call) ? "any" : /project\b/.test(call) ? "project" : "all";
  return `${role} ${project}`;
}

const ACTIONS: Record<string, string> = {
  "deployment-actions.ts:deployAction": "deploy project",
  "deployment-actions.ts:deployLatestAction": "deploy project",
  "deployment-actions.ts:rollbackAction": "deploy project",
  "deployment-actions.ts:promoteAction": "deploy project",
  "deployment-actions.ts:cancelAction": "deploy project",
  "deployment-actions.ts:retryAction": "deploy project",
  "deployment-actions.ts:approveAction": "deploy project",
  "deployment-actions.ts:rejectAction": "deploy project",
  "deployment-actions.ts:cancelHandoffAction": "deploy project",
  "preview-actions.ts:putPreviewAction": "deploy project",
  "preview-actions.ts:deletePreviewAction": "deploy project",
  "service-actions.ts:serviceAction": "deploy project",
  "job-actions.ts:runJobAction": "deploy project",
  "database-actions.ts:backupDatabaseAction": "deploy project",
  "commit-actions.ts:recentCommitsAction": "deploy project",
  "project-config-actions.ts:projectConfigVersionAction": "read project",
  "inbox-actions.ts:markAllReadAction": OWN,
  "inbox-actions.ts:markReadAction": OWN,
  "inbox-actions.ts:dismissAction": OWN,
  "monitoring-actions.ts:saveMonitoringAction": OWN,
  "server-restart-actions.ts:restartProgressAction": "read all",
  "step-up-actions.ts:unlockAction": OWN,
  "step-up-actions.ts:unlockStatusAction": OWN,
};

const PAGES: Record<string, string> = {
  "layout.tsx": OWN,
  "page.tsx": OWN,
  "no-access/page.tsx": OWN,
  "projects/page.tsx": OWN,
  "environments/page.tsx": OWN,
  "activity/page.tsx": OWN,
  "monitoring/page.tsx": OWN,
  "deployments/[id]/page.tsx": OWN,
  "settings/appearance/page.tsx": OWN,
  "settings/security/page.tsx": OWN,
  "servers/[id]/jobs/[name]/page.tsx": OWN,
  "servers/[id]/databases/[name]/page.tsx": OWN,
  "delivery/page.tsx": "read all",
  "servers/(list)/page.tsx": "read all",
  "servers/[id]/(tabs)/layout.tsx": "read all",
  "servers/[id]/(tabs)/page.tsx": "read all",
  "servers/[id]/(tabs)/containers/page.tsx": "read all",
  "servers/[id]/(tabs)/images/page.tsx": "read all",
  "servers/[id]/(tabs)/observed/page.tsx": "read all",
  "servers/[id]/(tabs)/proxy/page.tsx": "read all",
  "servers/[id]/(tabs)/system/page.tsx": "read all",
  "servers/[id]/(tabs)/traffic/page.tsx": "read all",
  "servers/[id]/containers/[name]/page.tsx": "read all",
  "servers/[id]/databases/page.tsx": "read all",
  "servers/[id]/jobs/page.tsx": "read all",
};

describe("what is open to less than an admin", () => {
  it("is this list of actions", () => {
    const open: Record<string, string> = {};
    for (const file of files(/(^|\/)[^/]*actions\.ts$/)) {
      for (const part of read(file).split(/^export async function /m).slice(1)) {
        const need = needOf(NEED.exec(part)?.[1] ?? "");
        if (need !== null) open[`${file}:${/^\w+/.exec(part)![0]}`] = need;
      }
    }
    expect(open).toEqual({ ...OWN_SECURITY(open), ...ACTIONS });
  });

  it("is this list of pages, and those of a project for who has it", () => {
    const open: Record<string, string> = {};
    for (const file of files(/^\(app\)\/.*(page|layout)\.tsx$|^\(app\)\/(page|layout)\.tsx$/)) {
      const name = file.slice("(app)/".length);
      for (const [, call] of read(file).matchAll(new RegExp(NEED, "g"))) {
        const need = needOf(call);
        if (name.startsWith("projects/[project]/")) expect(need, name).toBe("read project");
        else if (need !== null) open[name] = need;
      }
    }
    expect(open).toEqual(PAGES);
  });

  it("lets a page that takes a job, a database or a deployment by name check whose project it is", () => {
    for (const file of ["servers/[id]/jobs/[name]", "servers/[id]/databases/[name]", "deployments/[id]"]) expect(read(`(app)/${file}/page.tsx`), file).toMatch(/!maySee\(account, /);
  });
});

/** app/auth-actions.ts is each account's own factors and sessions, whatever it is called. */
function OWN_SECURITY(open: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(open).filter(([key, need]) => key.startsWith("auth-actions.ts:") && need === OWN));
}
