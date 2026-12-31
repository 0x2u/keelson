import type { Op } from "@/contract/types";

/**
 * Step-up: the dashboard holds root-equivalent access to every server, so what a stolen session could do is limited to what
 * is not dangerous until the operator proves, again and just now, the password and (when one is enrolled) the authenticator
 * code. This file is the policy, as pure functions: given what is stored and what is submitted, does the change need it?
 *
 * What needs it: anything that makes the server run something else or reach somewhere else (an edit of a project's or the
 * server's file that is not only a time or a count: a service's image, command, volumes, ports, routes, triggers, the
 * connections it uses), and everything the raw editor, a restored version, secrets, connections, servers, the address DNS
 * records point at, and the places a build runs can do. What does not: schedules, timeouts and retention counts, the events
 * that alert. Deploying, rolling back, promoting and approving are day-to-day work and never need it.
 */
export type StepUp = { required: false } | { required: true; reason: string };

const NO: StepUp = { required: false };

function need(reason: string): StepUp {
  return { required: true, reason };
}

/** A project created from a repository: its file is written and its secrets set, in one go, and a retry runs the steps after that write again. */
export function projectCreation(name: string, withSecrets: boolean): StepUp {
  return need(`Creating the project "${name}" writes its file${withSecrets ? " and its secrets" : ""}, which decide what runs on the server.`);
}

/** The keys of a file that only move a time or a count: changing them does not change what runs or where data goes. */
const TIMING_KEYS = new Set(["schedule", "timezone", "keep", "keep_days", "keep_pre_deploy", "timeout", "alert_after", "paused", "events", "thresholds", "cooldown"]);

/** An edit of a project's or the server's file by operations: sensitive unless every operation only sets a timing or a count. */
export function configEdit(ops: readonly Op[]): StepUp {
  const only = ops.length > 0 && ops.every((o) => TIMING_KEYS.has(String(o.path.findLast((k) => typeof k === "string") ?? "")));
  return only ? NO : need("This edit changes what a service runs, where its traffic goes, or where its data and alerts are sent.");
}

/** A connection's secrets written or deleted: they are the credentials a service or a channel uses. */
export function connectionChange(type: string, name: string, what: "write" | "delete"): StepUp {
  return need(what === "write" ? `The secrets of the connection ${type}/${name} are credentials the servers use.` : `Deleting the connection ${type}/${name} cuts what depends on it.`);
}

/** A service removed from a project's file. */
export function serviceRemoval(project: string, service: string): StepUp {
  return need(`Removing the service "${service}" of "${project}" takes it off the server.`);
}

/** A project's own file removed: its services leave the server. */
export function projectFileRemoval(project: string): StepUp {
  return need(`Removing the configuration file of the project "${project}" takes its services off the server.`);
}

/** A project renamed: its file is rewritten, on every server that holds one. */
export function projectRename(from: string, to: string): StepUp {
  return need(`Renaming the project "${from}" to "${to}" rewrites the configuration of every server that holds it.`);
}

/** A whole document written by hand, or an older version restored: anything can have changed. */
export function rawDocument(what: "editor" | "restore"): StepUp {
  return need(what === "editor" ? "The raw editor can change anything on the server." : "Restoring a version can change anything on the server.");
}

/** Stored secrets: they are what a service runs with. */
export function secrets(): StepUp {
  return need("Secrets are what a service runs with.");
}

/** Servers: adding one hands the dashboard's credentials to it, removing one drops its access. */
export function servers(what: "add" | "update" | "delete" | "install" | "uninstall"): StepUp {
  const text: Record<typeof what, string> = {
    add: "A server added here receives deployments and secrets.",
    update: "A server's address and credentials decide who receives deployments and secrets.",
    delete: "Removing a server drops the dashboard's access to it.",
    install: "Installing the agent over SSH runs commands as root on the server.",
    uninstall: "Uninstalling the agent removes it from the server.",
  };
  return need(text[what]);
}

/** A new way to sign in (an authenticator, a passkey): a stolen session would add its own to stay. */
export function factorChange(what: string): StepUp {
  return need(`Adding ${what} adds a way to sign in that survives the end of this session.`);
}

/** The GitHub App: its key lets the dashboard read and build every repository it is installed on. */
export function githubApp(): StepUp {
  return need("The GitHub App's credentials decide which repositories the servers build.");
}

/** A service linked to a repository and branch (or pointed at another one): what its builds compile and deploy. */
export function repoLink(service: string, repo: string, branch: string): StepUp {
  return need(`Linking "${service}" to ${repo} (${branch}) decides which source its builds run.`);
}

/** Building a service on another server: that server is sent the repository's source and a GitHub installation token for it. */
export function buildServer(builder: string): StepUp {
  return need(`Building on the server "${builder}" sends it the repository's source and a GitHub token to read it.`);
}

/** The webhook secret: whoever holds it can make the dashboard believe a delivery came from GitHub. */
export function webhookSecret(): StepUp {
  return need("The webhook secret decides which GitHub deliveries the dashboard believes.");
}

/**
 * A DNS record written at Cloudflare. A record that is new, for a host name the server's agent declares, points that host at
 * the server: nothing existing changes, and declaring the host needed the unlock. Anything else needs it: replacing what is
 * there (traffic of a live host moves) or a host name the server does not declare (the dashboard's Cloudflare token would
 * write into any zone of the account).
 */
export function dnsRecord(host: string, ctx: { declared: boolean; replacing: boolean }): StepUp {
  if (ctx.replacing) return need(`Replacing the DNS record of ${host} moves its traffic.`);
  if (!ctx.declared) return need(`${host} is not a host name this server serves: a DNS record for it decides where its traffic goes.`);
  return NO;
}

/** The public address of a server: the address its DNS records point at. */
export function publicAddress(): StepUp {
  return need("A server's public address is where its DNS records point.");
}

/** Restoring a backup over the live database. */
export function liveRestore(): StepUp {
  return need("Restoring over the live database replaces its data.");
}

/** A status page published or changed: anyone reads it. */
export function statusPageChange(): StepUp {
  return need("A status page is public: what it says is shown to anyone with its address.");
}

/** A backup of a server put back: its file, its projects and its secrets decide what runs. */
export function serverRestore(): StepUp {
  return need("Restoring a server replaces its configuration and its secrets.");
}

/** A database's data replaced by a copy of another's. */
export function databaseClone(target: string, from: string): StepUp {
  return need(`Cloning ${from} over ${target} replaces the data of ${target}.`);
}

/** A managed database's password changed: the services that use it stop connecting until they are redeployed. */
export function passwordRotation(database: string): StepUp {
  return need(`Rotating the password of ${database} changes a credential its services connect with.`);
}

/** The managed PostgreSQL moved to another version: every managed database of the server is away meanwhile. */
export function postgresVersion(version: number): StepUp {
  return need(`Moving PostgreSQL to version ${version} interrupts every managed database of the server for a while.`);
}

/** The data from before an upgrade deleted: there is no way back to them. */
export function postgresPrevious(): StepUp {
  return need("Deleting the data from before the upgrade of PostgreSQL cannot be undone.");
}

/** The hidden columns of a database's table shown in clear: passwords, tokens, keys, card numbers. */
export function dataReveal(database: string): StepUp {
  return need(`Revealing hidden columns of ${database} shows values that look like secrets (passwords, tokens, keys).`);
}

/** Downloading a copy of the dashboard's own database. */
export function dashboardCopy(): StepUp {
  return need("The copy holds every server's credentials (encrypted) and the sign-in data of this dashboard.");
}

/** Updating the dashboard to a new release: the host replaces the code that holds every server's credentials, and restarts it. */
export function dashboardUpdate(version: string): StepUp {
  return need(`Updating the dashboard to ${version} replaces the code that holds every server's credentials and restarts it.`);
}

/** Updating the agent of a server: the program that holds root-equivalent access to it is replaced by the one this dashboard sends, and restarted. */
export function agentSelfUpdate(server: string, version: string): StepUp {
  return need(`Updating the agent of "${server}" to ${version} replaces the program that deploys to it and restarts it.`);
}

/** Restarting the machine: everything on it stops, whoever uses it. */
export function restartServer(server: string): StepUp {
  return need(`Restarting "${server}" stops everything that runs on it for a while.`);
}

/** New credentials for a server: the old ones stop working, for whatever else of the operator's used them too. */
export function rotateCredentials(server: string): StepUp {
  return need(`Rotating the credentials of "${server}" replaces what this dashboard and your scripts use to reach it.`);
}

/** "Revoke all access": every other session and every API token stops. */
export function revokeEverything(): StepUp {
  return need("Revoking all access signs every other session out and stops every API token.");
}

/** Moving the dashboard to another address: the name every browser, agent and webhook reaches it by changes, and the old one stops working. */
export function changeAddress(domain: string): StepUp {
  return need(`Moving the dashboard to ${domain} changes the address every browser, server and webhook reaches it by, and the old address stops working.`);
}

/** Enabling the proxy of a server: a container is started on it that takes ports 80 and 443, and its server file changes. */
export function enableProxy(server: string): StepUp {
  return need(`Enabling the proxy of "${server}" starts a container on it that takes ports 80 and 443, and changes its server file.`);
}

/** What a session that has to be unlocked is told. */
export const STEP_UP_MESSAGE = "This is a sensitive change. Unlock changes first (the padlock in the top bar: your password and an authenticator code), then try again.";
