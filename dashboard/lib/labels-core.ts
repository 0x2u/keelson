/** "some_code.like-this" as "Some code like this": the fallback for a code nobody named here. */
export function humanise(code: string): string {
  const text = code.replace(/[._-]+/g, " ").trim();
  return text === "" ? code : text.charAt(0).toUpperCase() + text.slice(1);
}

const TRIGGERS: Record<string, string> = {
  api: "Dashboard or API",
  mcp: "MCP",
  cli: "Command line",
  manual: "Run now",
  push: "Push to the branch",
  tag: "Tag",
  workflow: "CI workflow",
  watch: "Change in the source folder",
  image_update: "New image in the registry",
  preview: "Pull request preview",
  promotion: "Promote",
  rollback: "Roll back",
  retry: "Retry",
  restore: "Restore",
  schedule: "Schedule",
  "catch-up": "Catch-up after a missed run",
};

/** What started a deployment (or a job run), in words. */
export function triggerLabel(trigger: string): string {
  return TRIGGERS[trigger] ?? humanise(trigger);
}

const STARTERS: Record<string, string> = {
  push: "a push",
  tag: "a tag",
  workflow: "CI",
  watch: "changed files",
  image_update: "a new image",
  preview: "a pull request",
  schedule: "its schedule",
  "catch-up": "a run that was missed",
};

/**
 * Who or what started something, to follow "by": "a push", "changed files", "claude" (the name of the token), "nora". What
 * started by itself is named by its cause, whatever name its actor has in the logs.
 */
export function startedBy(trigger: string | undefined, actor: string | undefined): string | undefined {
  const cause = trigger === undefined ? undefined : STARTERS[trigger];
  if (cause) return cause;
  if (!actor || actor.startsWith("/")) return undefined;
  if (actor === "github-webhook") return "a push";
  if (actor === "dashboard") return "the dashboard";
  return actor.replace(/^(token|user):/, "");
}

/** The verb for what a deployment did, the same in the UI, the notifications and the docs: Deploy, Roll back, Promote. */
export function deployVerb(trigger: string): "Deploy" | "Roll back" | "Promote" {
  return trigger === "rollback" ? "Roll back" : trigger === "promotion" ? "Promote" : "Deploy";
}

/** The noun for what a deployment did, for "<noun> of web failed": Deploy, Rollback, Promotion. */
export function deployNoun(trigger: string): "Deploy" | "Rollback" | "Promotion" {
  return trigger === "rollback" ? "Rollback" : trigger === "promotion" ? "Promotion" : "Deploy";
}

/** How a deployment that did not work ended, for "<noun> of web <ending>": the restore only exists for a deploy, so a roll back that failed just failed. */
export function deployEnding(trigger: string, status: string): string {
  if (status === "rolled_back") return "was rolled back";
  return status === "rollback_failed" && trigger !== "rollback" ? "failed and the previous version could not be restored" : "failed";
}
