import type { AuditEntry as AgentAuditEntry } from "@/contract/types";
import type { AuditEntry as DashboardAuditEntry } from "@/lib/auth/store";
import { humanise } from "@/lib/labels-core";
import { deploymentHref, projectHref, serverTabHref, serviceHref } from "@/lib/nav-core";
import type { Tone } from "@/lib/status-core";

// One humaniser for every audit line the dashboard shows: the agent's (per server, GET /v2/audit) and the dashboard's own
// (sign-ins, tokens, connections, and the operations it ran). Both turn a code into a sentence and a target, and say what
// kind of thing it was, so the Activity feed and the Security page read the same.

/** What an entry is about, for the Activity feed's filter. */
export type ActivityKind = "deployment" | "job" | "backup" | "change" | "security";

export const KIND_LABELS: Record<ActivityKind, string> = {
  deployment: "Deployments",
  job: "Jobs",
  backup: "Backups",
  change: "Config changes",
  security: "Security",
};

export interface Humanised {
  /** A short name for a badge: "Deployment". */
  label: string;
  tone: Tone;
  kind: ActivityKind;
  /** One line a person can read, without the actor: "Deployed shop/web". */
  sentence: string;
  /** False for a code nobody named here: the label is the code, made readable. */
  known: boolean;
}

// ---- The agent's audit log --------------------------------------------------------------------------------------------

interface AgentAction {
  label: string;
  tone: Tone;
  kind: ActivityKind;
  /** The sentence for a request the agent acted on; `name` is the target ("" when there is none). */
  done: (name: string) => string;
  /** The sentence for one it refused or could not apply. */
  failed: (name: string) => string;
}

const named = (text: string, name: string) => (name === "" ? text : `${text} ${name}`);
function action(label: string, tone: Tone, kind: ActivityKind, done: string, failed: string): AgentAction {
  return { label, tone, kind, done: (n) => named(done, n), failed: (n) => named(failed, n) };
}

/** Every action code the agent writes (agent/internal/api/audit.go, `service.<action>` and enroll.go): a test keeps this complete. */
export const AGENT_ACTIONS: Record<string, AgentAction> = {
  deploy: action("Deployment", "info", "deployment", "Deployed", "Could not deploy"),
  rollback: action("Rollback", "info", "deployment", "Rolled back", "Could not roll back"),
  promote: action("Promotion", "info", "deployment", "Promoted", "Could not promote"),
  "deployment.cancel": action("Deployment cancelled", "warning", "deployment", "Cancelled deployment", "Could not cancel deployment"),
  "deployment.approve": action("Deployment approved", "info", "deployment", "Approved deployment", "Could not approve deployment"),
  "deployment.reject": action("Deployment rejected", "warning", "deployment", "Rejected deployment", "Could not reject deployment"),
  "deployment.retry": action("Deployment retried", "info", "deployment", "Retried deployment", "Could not retry deployment"),
  "preview.deploy": action("Preview deployed", "info", "deployment", "Deployed preview", "Could not deploy preview"),
  "preview.remove": action("Preview removed", "muted", "change", "Removed preview", "Could not remove preview"),
  "artifact.export": action("Image sent", "info", "deployment", "Gave an image to another server", "Could not give an image to another server"),
  "artifact.import": action("Image received", "info", "deployment", "Received an image from another server", "Could not receive an image from another server"),
  "service.action": action("Service action", "info", "change", "Acted on service", "Could not act on service"),
  "service.start": action("Service started", "info", "change", "Started service", "Could not start service"),
  "service.stop": action("Service stopped", "warning", "change", "Stopped service", "Could not stop service"),
  "service.restart": action("Service restarted", "info", "change", "Restarted service", "Could not restart service"),
  "project.save": action("Project file saved", "warning", "change", "Saved the file of project", "Could not save the file of project"),
  "project.edit": action("Project file edited", "warning", "change", "Edited the file of project", "Could not edit the file of project"),
  "project.restore": action("Project file restored", "warning", "change", "Restored a version of the file of project", "Could not restore a version of the file of project"),
  "project.delete": action("Project deleted", "warning", "change", "Deleted project", "Could not delete project"),
  "server.save": action("Server file saved", "warning", "change", "Saved the server file", "Could not save the server file"),
  "server.edit": action("Server file edited", "warning", "change", "Edited the server file", "Could not edit the server file"),
  "server.restore": action("Server file restored", "warning", "change", "Restored a version of the server file", "Could not restore a version of the server file"),
  "secrets.set": action("Secrets set", "warning", "change", "Set secrets of", "Could not set secrets of"),
  "secrets.unset": action("Secrets removed", "warning", "change", "Removed secrets of", "Could not remove secrets of"),
  "secrets.delete": action("Secrets deleted", "warning", "change", "Deleted every secret of", "Could not delete the secrets of"),
  "connection.set": action("Connection set", "warning", "change", "Gave the server connection", "Could not give the server connection"),
  "connection.delete": action("Connection removed", "warning", "change", "Removed connection", "Could not remove connection"),
  "connection.test": action("Connection tested", "info", "change", "Tested connection", "Could not test connection"),
  "agent.update": action("Agent update", "warning", "change", "Accepted an update of the agent to", "Could not accept an update of the agent to"),
  "server.restart": action("Restart planned", "warning", "change", "Planned a restart of the server for", "Could not plan a restart of the server"),
  "server.restart_cancel": action("Restart cancelled", "info", "change", "Cancelled the restart of the server planned for", "Could not cancel the restart of the server"),
  "server.restarting": action("Server restarting", "warning", "change", "Restarted the server:", "Could not restart the server:"),
  "server.restarted": action("Server restarted", "info", "change", "Checked the server after its restart:", "Could not check the server after its restart:"),
  "server.restart_failed": action("Restart failed", "danger", "change", "The restart of the server failed:", "The restart of the server failed:"),
  "proxy.enable": action("Proxy enabled", "warning", "change", "Enabled the proxy", "Could not enable the proxy"),
  "server.backup": action("Server backed up", "info", "change", "Backed up the server", "Could not back up the server"),
  "server.recovery_drill": action("Recovery drill started", "info", "change", "Started a recovery drill of the server", "Could not start a recovery drill of the server"),
  "server.restore_backup": action("Server restored", "warning", "change", "Opened or restored a backup of the server", "Could not restore the server"),
  "system.cleanup": action("Disk cleaned up", "warning", "change", "Cleaned up the disk", "Could not clean up the disk"),
  "system.prune_build_cache": action("Build cache pruned", "muted", "change", "Pruned the build cache", "Could not prune the build cache"),
  "observed.adopt": action("Container adopted", "warning", "change", "Adopted container", "Could not adopt container"),
  "server.dashboard-backup": action("Dashboard copy stored", "info", "change", "Stored a copy of the dashboard's database", "Could not store a copy of the dashboard's database"),
  "notifications.server": { label: "Server report", tone: "info", kind: "change", done: () => "Told its channels about another server", failed: () => "Could not tell its channels about another server" },
  "notifications.site": { label: "Site report", tone: "info", kind: "change", done: () => "Told its channels what visitors get of a site", failed: () => "Could not tell its channels what visitors get of a site" },
  "notifications.test": { label: "Test alert", tone: "info", kind: "change", done: () => "Sent a test alert", failed: () => "Could not send a test alert" },
  "job.run": action("Job run", "muted", "job", "Ran job", "Could not run job"),
  "database.backup": action("Backup", "info", "backup", "Backed up", "Could not back up"),
  "database.restore": action("Database restore", "warning", "backup", "Restored", "Could not restore"),
  "database.restore_test": action("Restore test", "info", "backup", "Tested a restore of", "Could not test a restore of"),
  "database.verify_key": action("Key proof", "info", "backup", "Checked the backup key of", "Could not check the backup key of"),
  "database.read": action("Data read", "info", "backup", "Read the data of", "Could not read the data of"),
  "database.clone": action("Database clone", "warning", "backup", "Cloned", "Could not clone"),
  "database.rotate_password": action("Database password rotated", "warning", "security", "Rotated the password of", "Could not rotate the password of"),
  "postgres.update": action("PostgreSQL update", "info", "change", "Started an update of PostgreSQL", "Could not start an update of PostgreSQL"),
  "mysql.update": action("MySQL update", "info", "change", "Started an update of MySQL", "Could not start an update of MySQL"),
  "postgres.upgrade": action("PostgreSQL upgrade", "warning", "change", "Started an upgrade of PostgreSQL", "Could not start an upgrade of PostgreSQL"),
  "postgres.revert": action("PostgreSQL put back", "warning", "change", "Put PostgreSQL back on its earlier data", "Could not put PostgreSQL back on its earlier data"),
  "postgres.drop_previous": action("Old PostgreSQL data deleted", "warning", "change", "Deleted the data from before the upgrade of PostgreSQL", "Could not delete the data from before the upgrade of PostgreSQL"),
  enroll: action("Dashboard enrolment", "warning", "security", "Enrolled a dashboard with this agent", "Refused a dashboard's enrolment"),
  "credentials.rotate": action("Credential rotation", "warning", "security", "Took new credentials, next to the old ones", "Refused new credentials"),
  "credentials.confirm": action("Credentials rotated", "warning", "security", "Replaced its credentials: the old ones no longer work", "Could not confirm new credentials"),
  "credentials.abort": action("Credential rotation dropped", "warning", "security", "Dropped a rotation of its credentials", "Could not drop a rotation of its credentials"),
  "certificates.renew": action("Certificate renewed", "info", "security", "Renewed its server certificate", "Could not renew its server certificate"),
};

export interface AuditOutcome {
  ok: boolean;
  label: string;
  tone: Tone;
}

/** Whether the agent accepted the request, and if not, how to say so: 409 is valid but not applied, 400 invalid. */
export function auditOutcome(status: number): AuditOutcome {
  if (status < 400) return { ok: true, label: "OK", tone: "success" };
  if (status === 401 || status === 403) return { ok: false, label: "Refused", tone: "danger" };
  if (status === 409) return { ok: false, label: "Not applied", tone: "warning" };
  if (status === 400) return { ok: false, label: "Rejected", tone: "warning" };
  return { ok: false, label: "Failed", tone: "danger" };
}

export interface AuditTarget {
  /** What the request was about: "shop/web@staging", "shop", "deployment d1", "telegram/ops"; empty when there is nothing to name. */
  text: string;
  href?: string;
  /** What else the entry says, in words. */
  note?: string;
  /** The project, service and environment it concerns, for the feed's filters. */
  project?: string;
  service?: string;
  env?: string;
}

/** "project/service@env" as the agent writes a reference in a path and in a detail. */
const REF = /^([^/\s@]+)\/([^/\s@]+)@([^/\s:]+)/;

const refText = (project: string, service: string, env: string): string => `${project}/${service}${env === "production" ? "" : `@${env}`}`;

/** The detail of an entry without the reference it starts with: "shop/web@prod: note" is the note "note", "shop/web@prod into x" is "into x". */
function afterRef(detail: string, ref: string): string | undefined {
  const rest = detail.startsWith(ref) ? detail.slice(ref.length).replace(/^:?\s*/, "") : detail;
  return rest === "" ? undefined : rest;
}

/**
 * What an audit entry was about. The agent writes no structured target: the request path names it (a project, a service by
 * its reference, a deployment, a connection) and the detail adds what the handler noted. An entry about nothing nameable
 * (the server's own file, an enrolment) has an empty target.
 */
export function auditTarget(entry: Pick<AgentAuditEntry, "path" | "action" | "detail">, serverId: string): AuditTarget {
  const path = entry.path.replace(/^\/v2/, "");
  const detail = entry.detail ?? "";

  const service = /^\/services\/([^/]+)\/([^/@]+)@([^/]+)/.exec(path);
  if (service) {
    const [, project, name, env] = service;
    const ref = `${project}/${name}@${env}`;
    return { text: refText(project, name, env), href: serviceHref({ project, service: name, env }), note: afterRef(detail, ref), project, service: name, env };
  }

  const environment = /^\/projects\/([^/]+)\/environments\/([^/]+)/.exec(path);
  if (environment) {
    // The detail is "shop/@pr-12": the project, then the environment the preview made.
    const [, project, pr] = environment;
    const env = /\/@(.+)$/.exec(detail)?.[1] ?? `pr-${pr}`;
    return { text: `${project}@${env}`, href: entry.action === "preview.remove" ? undefined : projectHref(project), project, env };
  }

  const project = /^\/projects\/([^/]+)/.exec(path);
  if (project) {
    const name = decodeURIComponent(project[1]);
    return { text: name, href: entry.action === "project.delete" ? undefined : projectHref(name), project: name };
  }

  const deployment = /^\/deployments\/([^/]+)/.exec(path);
  if (deployment) {
    const id = decodeURIComponent(deployment[1]);
    const ref = REF.exec(detail);
    // "shop/web@staging d1" from a retry, "d1: the comment" from a decision.
    const note = detail.includes(": ") ? detail.slice(detail.indexOf(": ") + 2) : undefined;
    return {
      text: `deployment ${id}`,
      href: deploymentHref(id),
      ...(note ? { note } : {}),
      ...(ref ? { project: ref[1], service: ref[2], env: ref[3] } : {}),
    };
  }

  const connection = /^\/connections\/([^/]+)\/([^/]+)/.exec(path);
  if (connection) return { text: `${decodeURIComponent(connection[1])}/${decodeURIComponent(connection[2])}`, href: entry.action === "connection.delete" ? undefined : "/settings/connections" };

  if (path.startsWith("/secrets")) {
    // The detail is the scope: "server", "project:shop", "env:shop/@staging".
    const scope = detail === "" ? "the server" : detail;
    const owner = /^(?:project|env):([^/@]+)/.exec(detail)?.[1];
    return { text: scope, ...(owner ? { project: owner } : {}) };
  }

  const observed = /^\/server\/observed\/([^/]+)\/adopt$/.exec(path);
  if (observed) {
    // "web-1 -> shop/web@production": the container, then the service that took it.
    const to = REF.exec(detail.split(" -> ")[1] ?? "");
    return { text: decodeURIComponent(observed[1]), href: serverTabHref(serverId, "observed"), ...(to ? { project: to[1], service: to[2], env: to[3] } : {}) };
  }

  if (path === "/system/cleanup") return { text: "", note: detail || undefined };

  if (entry.action === "enroll") return { text: "", note: detail.replace(/^code \S+ /, "") || undefined };
  if (path.startsWith("/artifacts/")) {
    // "shop/web@production sha256:…": the service, then the version.
    const ref = REF.exec(detail);
    return ref ? { text: refText(ref[1], ref[2], ref[3]), href: serviceHref({ project: ref[1], service: ref[2], env: ref[3] }), project: ref[1], service: ref[2], env: ref[3] } : { text: "" };
  }
  return { text: "" };
}

export interface AgentAuditLine extends Humanised {
  target: AuditTarget;
  outcome: AuditOutcome;
}

/** One agent audit entry in words: the badge label, the sentence ("Deployed shop/web"), the target to link, and what came of it. */
export function describeAgentAudit(entry: Pick<AgentAuditEntry, "action" | "path" | "detail" | "status">, serverId: string): AgentAuditLine {
  const known = AGENT_ACTIONS[entry.action];
  const target = auditTarget(entry, serverId);
  const outcome = auditOutcome(entry.status);
  if (!known) {
    const label = humanise(entry.action);
    return { label, tone: "warning", kind: "change", sentence: outcome.ok ? label : `${label} (${outcome.label.toLowerCase()})`, known: false, target, outcome };
  }
  // An enrolment's sentence is its own outcome ("redeemed", "rejected (expired)"): the target is the code, never shown.
  const name = entry.action === "enroll" ? "" : target.text;
  return { label: known.label, tone: known.tone, kind: known.kind, sentence: outcome.ok ? known.done(name) : known.failed(name), known: true, target, outcome };
}

// ---- The dashboard's own audit log ------------------------------------------------------------------------------------

interface DashboardEvent {
  label: string;
  tone: Tone;
  kind: ActivityKind;
  /** The sentence; `detail` is what the dashboard recorded (never a secret). */
  sentence: (detail: string) => string;
  /** Whether the Activity feed lists it: sign-outs, and what the agent's own audit log already says, are left out. */
  feed: boolean;
}

function event(label: string, tone: Tone, kind: ActivityKind, sentence: string | ((detail: string) => string), feed = true): DashboardEvent {
  return { label, tone, kind, sentence: typeof sentence === "string" ? () => sentence : sentence, feed };
}
const withDetail = (text: string) => (d: string) => (d === "" ? text : `${text}: ${d}`);

/** The reason an operation failed, written at the end of its detail: "shop/web@staging (busy: another deployment is running)". */
const REASON = / \(([a-z_]+): (.*)\)$/s;

/**
 * An operation of lib/ops, as `audited` writes it: "<server>: <subject> [what came of it]". The sentence names the server last
 * ("Approved deployment d1 on server-a"); a failure's reason closes it.
 */
function opsSentence(verb: string, detail: string, onServer: boolean): string {
  const split = onServer ? /^(.+?): (.*)$/s.exec(detail) : null;
  const server = split?.[1];
  const rest = split?.[2] ?? detail;
  const reason = REASON.exec(rest);
  const subject = reason ? rest.slice(0, reason.index) : rest;
  return `${verb}${subject === "" ? "" : ` ${subject}`}${server ? ` on ${server}` : ""}${reason ? `: ${reason[2]}` : ""}`;
}

/**
 * An operation and its failure, as two events. The operation that worked is also in the agent's audit log (the call reached
 * it), so the feed lists the agent's line, which names who asked; `mirrored: false` is for what only the dashboard knows. A
 * failure is always listed: it may never have reached an agent.
 */
function operation(code: string, label: string, kind: ActivityKind, done: string, failed: string, opts: { mirrored?: boolean; onServer?: boolean } = {}): Record<string, DashboardEvent> {
  const { mirrored = true, onServer = true } = opts;
  return {
    [code]: event(label, "info", kind, (d) => opsSentence(done, d, onServer), !mirrored),
    [`${code}_failed`]: event(`${label} failed`, "danger", kind, (d) => opsSentence(failed, d, onServer)),
  };
}

/**
 * Every event code the dashboard records. A test scans the source for `audit(` and `record(` calls, so a new code cannot be
 * added without a sentence here.
 */
export const DASHBOARD_EVENTS: Record<string, DashboardEvent> = {
  login: event("Signed in", "success", "security", (d) => (d === "" ? "Signed in" : `Signed in (${d.replace(/\+/g, " + ")})`)),
  login_failed: event("Failed sign-in", "danger", "security", (d) => (d === "" ? "A sign-in failed" : `A sign-in failed (${d})`)),
  logout: event("Signed out", "muted", "security", "Signed out", false),
  setup_completed: event("Setup completed", "success", "security", "Finished the first-run setup and set the admin password"),
  setup_failed: event("Setup token refused", "danger", "security", (d) => (d === "" ? "The first-run setup refused a token" : `The first-run setup refused a token (${d})`)),
  recovery_file_downloaded: event("Recovery file downloaded", "warning", "security", "Downloaded the recovery file with the master key"),
  totp_enabled: event("Authenticator enabled", "info", "security", "Turned on the authenticator app"),
  totp_disabled: event("Authenticator disabled", "warning", "security", "Turned off the authenticator app"),
  passkey_added: event("Passkey added", "info", "security", "Added a passkey"),
  passkey_removed: event("Passkey removed", "warning", "security", "Removed a passkey"),
  recovery_codes_regenerated: event("Recovery codes regenerated", "warning", "security", "Generated new recovery codes"),
  recovery_code_used: event("Recovery code used", "warning", "security", (d) => (d === "" ? "Signed in with a recovery code" : `Signed in with a recovery code (${d})`)),
  session_revoked: event("Session signed out", "warning", "security", "Signed a session out"),
  sessions_revoked: event("Other sessions signed out", "warning", "security", (d) => (d === "" ? "Signed the other sessions out" : `Signed out ${d}`)),
  step_up_granted: event("Changes unlocked", "warning", "security", (d) => (d === "" ? "Unlocked sensitive changes for ten minutes" : `Unlocked sensitive changes for ten minutes (signed in with ${d.replace(/\+/g, " + ")})`)),
  step_up_failed: event("Unlock failed", "danger", "security", (d) => (d === "" ? "An attempt to unlock sensitive changes failed" : `An attempt to unlock sensitive changes failed (${d})`)),
  step_up_required: event("Unlock asked for", "info", "security", (d) => (d === "" ? "A sensitive change asked the session to unlock" : `Asked to unlock for: ${d}`), false),
  security_confirm_failed: event("Password confirmation failed", "danger", "security", "A password confirmation failed"),
  api_token_created: event("API token created", "info", "security", (d) => (d === "" ? "Created an API token" : `Created API token ${d}`)),
  api_token_revoked: event("API token revoked", "warning", "security", (d) => (d === "" ? "Revoked an API token" : `Revoked API token ${d}`)),
  api_denied: event("API call refused", "danger", "security", (d) => (d === "" ? "An API call was refused" : `An API call was refused: ${d}`)),
  dashboard_backup_plan: event("Dashboard backup set", "info", "security", withDetail("Set the automatic copies of the dashboard's database")),
  dashboard_backup: event("Dashboard copy downloaded", "info", "security", (d) => (d === "" ? "Downloaded a copy of the dashboard's database" : `Downloaded a copy of the dashboard's database (${d})`)),
  agent_update_requested: event("Agent update requested", "warning", "security", (d) => (d === "" ? "Requested an update of a server's agent" : `Requested an update of a server's agent (${d})`)),
  server_restart_planned: event("Server restart planned", "warning", "change", withDetail("Planned a restart of a server")),
  server_restart_cancelled: event("Server restart cancelled", "info", "change", withDetail("Cancelled the restart of a server")),
  proxy_enable_requested: event("Proxy enabled", "warning", "change", (d) => (d === "" ? "Enabled the proxy of a server" : `Enabled the proxy of a server (${d})`)),
  dashboard_update_requested: event("Dashboard update requested", "warning", "security", (d) => (d === "" ? "Requested an update of the dashboard" : `Requested an update of the dashboard (${d})`)),

  server_rotation_started: event("Credential rotation", "warning", "security", (d) => (d === "" ? "Started rotating a server's credentials" : `Started rotating the credentials of ${d}`)),
  server_rotated: event("Credentials rotated", "warning", "security", (d) => (d === "" ? "Rotated a server's credentials" : `Rotated the credentials of ${d}`)),
  server_rotation_abandoned: event("Credential rotation dropped", "warning", "security", (d) => (d === "" ? "A rotation of a server's credentials was not completed" : `The rotation of the credentials of ${d} was not completed`)),

  // "Revoke all access" (lib/revoke-core.ts), from the Security page or the command line: one entry per part.
  access_sessions_revoked: event("Sessions revoked", "danger", "security", (d) => `Signed every session out: ${d}`),
  access_tokens_revoked: event("API tokens revoked", "danger", "security", (d) => `Revoked every API token: ${d}`),
  access_logins_dropped: event("Pending sign-ins dropped", "danger", "security", (d) => `Dropped the sign-ins that were under way: ${d}`),
  access_codes_dropped: event("Enrolment codes dropped", "danger", "security", (d) => `Dropped the unused enrolment codes: ${d}`),

  access_links_dropped: event("Password links dropped", "danger", "security", (d) => `Dropped the unused password links: ${d}`),

  account_created: event("Account created", "info", "security", withDetail("Created an account")),
  account_updated: event("Account changed", "warning", "security", withDetail("Changed an account")),
  account_disabled: event("Account disabled", "warning", "security", withDetail("Disabled an account and signed it out")),
  account_enabled: event("Account enabled", "info", "security", withDetail("Enabled an account")),
  account_deleted: event("Account deleted", "danger", "security", withDetail("Deleted an account")),
  account_link_created: event("Password link made", "warning", "security", withDetail("Made a link that sets the password of an account")),
  account_factors_cleared: event("Second factor removed", "danger", "security", withDetail("Removed the second factor of an account")),
  account_password_set: event("Password set", "warning", "security", "Set a password with a link"),
  account_link_refused: event("Password link refused", "danger", "security", "Refused a link that does not work"),
  sso_saved: event("Single sign-on set", "warning", "security", withDetail("Set the identity provider")),
  sso_removed: event("Single sign-on removed", "warning", "security", withDetail("Removed the identity provider")),
  sso_failed: event("Single sign-on failed", "danger", "security", withDetail("A sign-in at the identity provider failed")),
  password_changed: event("Password changed", "warning", "security", "Changed their password"),

  // What an operator, or an API token, asked a server for (lib/ops): the agent's audit log says it too when it got through.
  ...operation("deployment_deploy", "Deploy", "deployment", "Deployed", "Could not deploy"),
  ...operation("deployment_rollback", "Rollback", "deployment", "Rolled back", "Could not roll back"),
  ...operation("deployment_promote", "Promotion", "deployment", "Promoted", "Could not promote"),
  ...operation("deployment_cancel", "Deployment cancelled", "deployment", "Cancelled", "Could not cancel"),
  ...operation("deployment_approve", "Deployment approved", "deployment", "Approved", "Could not approve"),
  ...operation("deployment_reject", "Deployment rejected", "deployment", "Rejected", "Could not reject"),
  ...operation("deployment_retry", "Deployment retried", "deployment", "Retried", "Could not retry"),
  // A commit of a service that builds on another server (build.on): the dashboard carries it from the builder to the server that runs it, and only the dashboard knows.
  handoff_start: event("Build handed to another server", "info", "deployment", withDetail("Started a build on another server")),
  handoff_done: event("Image handed over", "info", "deployment", withDetail("Handed a built image to the server that runs it")),
  handoff_failed: event("Handoff failed", "danger", "deployment", withDetail("A build handed to another server was not deployed")),
  ...operation("handoff_cancel", "Handoff cancelled", "deployment", "Cancelled build handoff", "Could not cancel build handoff", { mirrored: false }),
  ...operation("service_start", "Service started", "change", "Started", "Could not start"),
  ...operation("service_stop", "Service stopped", "change", "Stopped", "Could not stop"),
  ...operation("service_restart", "Service restarted", "change", "Restarted", "Could not restart"),
  ...operation("preview_put", "Preview deployed", "deployment", "Deployed preview", "Could not deploy preview"),
  ...operation("preview_delete", "Preview removed", "change", "Removed preview", "Could not remove preview"),
  ...operation("config_put", "Project file saved", "change", "Saved the file of project", "Could not save the file of project"),
  ...operation("config_patch", "Project file edited", "change", "Edited the file of project", "Could not edit the file of project"),
  ...operation("config_restore", "Project file restored", "change", "Restored the file of project", "Could not restore the file of project"),
  ...operation("project_delete", "Project deleted", "change", "Deleted project", "Could not delete project"),
  ...operation("secrets_set", "Secrets set", "change", "Set secrets of", "Could not set secrets of"),
  ...operation("secrets_delete", "Secrets deleted", "change", "Deleted every secret of", "Could not delete the secrets of"),
  ...operation("notifications_channels", "Notification channels changed", "change", "Changed", "Could not change"),
  ...operation("notifications_links", "Links of the alerts changed", "change", "Changed", "Could not change"),
  ...operation("notifications_thresholds", "Alert rules changed", "change", "Changed", "Could not change"),
  ...operation("notifications_test", "Test alert", "change", "Sent a", "Could not send a"),
  ...operation("server_backup", "Server backed up", "change", "Backed up", "Could not back up"),
  ...operation("recovery_drill", "Recovery drill started", "change", "Started a drill on", "Could not start a drill on"),
  ...operation("server_restore", "Server restored", "change", "Restored", "Could not restore"),
  ...operation("server_restore_preview", "Server backup opened", "change", "Opened a backup of", "Could not open the backup of"),
  ...operation("system_cleanup", "Disk cleaned up", "change", "Cleaned up", "Could not clean up"),

  // The connections library lives in the dashboard: only the push to a server reaches an agent, which then lists it as its own.
  ...operation("connection_create", "Connection created", "change", "Created connection", "Could not create connection", { mirrored: false, onServer: false }),
  ...operation("connection_update", "Connection edited", "change", "Edited connection", "Could not edit connection", { mirrored: false, onServer: false }),
  ...operation("connection_rotate", "Connection secret replaced", "change", "Replaced a secret of connection", "Could not replace a secret of connection", { mirrored: false, onServer: false }),
  ...operation("connection_assign", "Connection assigned", "change", "Assigned connection", "Could not assign connection", { mirrored: false, onServer: false }),
  ...operation("connection_unassign", "Connection unassigned", "change", "Removed from a server connection", "Could not remove from a server connection", { mirrored: false, onServer: false }),
  ...operation("connection_push", "Connection pushed", "change", "Pushed connection", "Could not push connection", { mirrored: false, onServer: false }),
  ...operation("connection_delete", "Connection deleted", "change", "Deleted connection", "Could not delete connection", { mirrored: false, onServer: false }),
  ...operation("connection_test", "Connection tested", "change", "Tested connection", "Could not test connection", { mirrored: false, onServer: false }),

  attention_aside: event("Put aside", "muted", "change", withDetail("Put aside in Needs attention")),
  status_page_saved: event("Status page saved", "info", "change", withDetail("Published a status page")),
  status_page_deleted: event("Status page deleted", "info", "change", withDetail("Deleted a status page")),
  attention_back: event("Shown again", "muted", "change", "Showed again an item put aside in Needs attention", false),
  server_enrol: event("Server added", "info", "change", (d) => (d === "" ? "Added a server" : `Added server ${d}`)),
  relay_enrol: event("Build machine connected", "info", "change", (d) => (d === "" ? "A machine connected to this dashboard" : `Machine ${d} connected to this dashboard`)),
  relay_enrol_server: event("Server connected", "info", "change", (d) => (d === "" ? "A server connected to this dashboard" : `Server ${d} connected to this dashboard`)),
  relay_code_created: event("Machine code created", "info", "change", "Made a code for a machine that connects to this dashboard"),
  address_change_requested: event("Dashboard address change asked", "warning", "change", "Asked the host to serve this dashboard at another address"),
  connect_this_machine_requested: event("This machine added as a server", "warning", "change", "Asked the host to install the Keelson agent on the machine that runs this dashboard and connect it as a server"),
  agent_uninstalled: event("Agent uninstalled", "warning", "change", (d) => (d === "" ? "Uninstalled an agent" : `Uninstalled the agent of ${d}`)),
  github_connected: event("GitHub connected", "info", "change", (d) => (d === "" ? "Connected GitHub" : `Connected GitHub as ${d}`)),
  github_disconnected: event("GitHub disconnected", "warning", "change", "Disconnected GitHub"),
  github_app_saved: event("GitHub App saved", "info", "change", (d) => (d === "" ? "Saved a GitHub App" : `Saved ${d}`)),
  github_app_removed: event("GitHub App removed", "warning", "change", (d) => (d === "" ? "Removed the GitHub App" : `Removed ${d}`)),
  github_app_hook_moved: event("GitHub webhook moved", "warning", "change", (d) => (d === "" ? "Moved the webhook of the GitHub App" : `Moved the webhook of the GitHub App ${d}`)),
  github_app_connect_started: event("GitHub App setup started", "info", "change", (d) => (d === "" ? "Started creating a GitHub App" : `Started creating a GitHub App (${d})`)),
  github_app_created: event("GitHub App created", "info", "change", (d) => (d === "" ? "Created a GitHub App" : `Created ${d}`)),
  github_app_connect_failed: event("GitHub App setup failed", "danger", "change", (d) => (d === "" ? "Creating the GitHub App failed" : `Creating the GitHub App failed: ${d}`)),
  github_app_callback_refused: event("GitHub callback refused", "danger", "security", (d) => (d === "" ? "Refused a GitHub callback" : `Refused a GitHub callback (${d})`)),
  webhook_delivery: event("Webhook delivery", "muted", "change", withDetail("Handled a GitHub webhook"), false),
  webhook_secret_removed: event("Webhook secret removed", "warning", "security", "Removed the GitHub webhook secret"),
  cloudflare_connected: event("Cloudflare connected", "info", "change", (d) => (d === "" ? "Connected Cloudflare" : `Connected Cloudflare (${d.replace(/, token \S+$/, "")})`)),
  dns_record_created: event("DNS record created", "info", "change", (d) => (d === "" ? "Created a DNS record" : `Created a DNS record: ${d}`)),
  dns_record_replaced: event("DNS record replaced", "warning", "change", (d) => (d === "" ? "Replaced a DNS record" : `Replaced a DNS record: ${d}`)),
  server_public_ip_set: event("Server address set", "info", "change", (d) => (d === "" ? "Set a server's public address" : `Set the public address of ${d}`)),
  services_domain_set: event("Services domain set", "info", "change", (d) => (d === "" ? "Set a server's services domain" : `Set the services domain of ${d}`)),
  cloudflare_disconnected: event("Cloudflare disconnected", "warning", "change", "Disconnected Cloudflare"),
};

export interface DashboardAuditLine extends Humanised {
  /** In the Activity feed. */
  feed: boolean;
}

/** One dashboard audit entry in words. Never prints the raw code, except for a code it does not know, made readable. */
export function describeDashboardAudit(entry: Pick<DashboardAuditEntry, "event" | "detail">): DashboardAuditLine {
  const detail = entry.detail ?? "";
  const known = DASHBOARD_EVENTS[entry.event];
  if (!known) {
    const label = humanise(entry.event);
    return { label, tone: "muted", kind: "change", sentence: detail === "" ? label : `${label}: ${detail}`, known: false, feed: false };
  }
  return { label: known.label, tone: known.tone, kind: known.kind, sentence: known.sentence(detail), known: true, feed: known.feed };
}

const INTEGRATION_EVENT = /^(github_|webhook_|cloudflare_)/;

/** The settings page where a dashboard event can be looked into; none for what has no page of its own. */
export function dashboardAuditHref(event: string): string | undefined {
  if (event === "api_denied" || event.startsWith("api_token")) return "/settings/api-tokens";
  if (event.startsWith("account_") || event.startsWith("sso_")) return "/settings/accounts";
  if (event.startsWith("connection_")) return "/settings/connections";
  if (INTEGRATION_EVENT.test(event)) return "/settings/connections";
  if (event === "dashboard_backup") return "/settings/backup";
  if (event === "server_enrol" || event === "relay_enrol" || event === "relay_enrol_server" || event === "agent_uninstalled") return "/servers";
  return DASHBOARD_EVENTS[event]?.kind === "security" ? "/settings/security" : undefined;
}
