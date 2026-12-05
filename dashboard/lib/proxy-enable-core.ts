import type { ErrorReason, ProxyEnableOutcome, ProxyEnableResult, ProxyStatus } from "@/contract/types";
import { AgentError } from "@/lib/agent-core";
import { parseIp, urlHost } from "@/lib/address-core";

// "Enable the proxy": one click makes a server ready to serve its services on a domain. The agent starts the Caddy container
// it owns, writes platform.proxy in the server's file and waits until the proxy is in sync (POST /v2/server/proxy/enable); the
// dashboard asks, says what will happen, and says what to do next. Everything here is pure: what the Proxy tab shows for what
// the agent says, the words of the card, and how a failure is put.

/** What the agent said about a server's proxy: its status, "unsupported" for an agent from before the endpoint, null when it could not be read. */
export type ProxyRead = ProxyStatus | "unsupported" | null;

/**
 * What the Proxy tab shows.
 * - `enable`: no proxy yet: the card with the button. `external` says a Caddy the agent did not start already answers.
 * - `repair`: the proxy is configured and the Caddy container of the agent does not answer: the page shows it and offers to start it again.
 * - `ready`: the proxy is configured: what is there today.
 * - `unsupported`: the agent is older than the endpoint.
 * - `unknown`: the agent did not say.
 */
export type ProxyTab = { kind: "enable"; external: boolean; admin: string } | { kind: "repair"; container: string; state: string } | { kind: "ready" } | { kind: "unsupported" } | { kind: "unknown" };

export function proxyTab(read: ProxyRead): ProxyTab {
  if (read === "unsupported") return { kind: "unsupported" };
  if (read === null) return { kind: "unknown" };
  if (!read.configured) return { kind: "enable", external: read.answering && !read.managed, admin: read.admin };
  if (read.managed && !read.answering) return { kind: "repair", container: read.container?.name ?? "keelson-proxy", state: read.container?.state ?? "stopped" };
  return { kind: "ready" };
}

/** True for a server with no proxy: its routes have nothing to serve them. */
export const noProxy = (read: ProxyRead): boolean => read !== null && read !== "unsupported" && !read.configured;

// --- the words of the card ---------------------------------------------------------------------------------------------

export const CARD_TITLE = "Serve your services on a domain";

/** The plain-words list of what Enable the proxy does, shown on the card. */
export function whatHappens(tab: Extract<ProxyTab, { kind: "enable" }>): string[] {
  if (tab.external) {
    return [
      `A Caddy that Keelson did not start already answers on ${tab.admin}. It stays as it is: no container is started.`,
      "Keelson then drives that Caddy and replaces its configuration with its own, which holds the routes of your projects.",
      "Certificates come by themselves, once a DNS record points a domain at this server.",
    ];
  }
  return [
    "Keelson starts Caddy, a web server, in a container on this server (keelson-proxy). It uses ports 80 and 443, so nothing else may listen on them.",
    "Caddy gets the HTTPS certificates by itself, as soon as a DNS record points a domain at this server.",
    "Your services keep running as they are. Nothing is served on a domain until you give one to a service.",
  ];
}

/** The line under the confirmation's title. */
export function confirmText(tab: Extract<ProxyTab, { kind: "enable" }>, server: string): string {
  return tab.external
    ? `Keelson will drive the Caddy that already answers on ${tab.admin} and add the proxy to the file of ${server}. No container is started.`
    : `Keelson starts a Caddy container on ${server}, which takes ports 80 and 443, and adds the proxy to the server's file. Nothing else changes. The first time, Docker pulls the Caddy image, which can take a minute.`;
}

export const PROGRESS_TEXT = "Starting Caddy and waiting until the proxy answers. The first time, the Caddy image is pulled, which can take a minute.";

export const REPAIR_BUTTON = "Start Caddy again";

/** What the proxy has become, after a request that worked. */
export interface Summary {
  title: string;
  detail: string;
}

const TITLES: Record<ProxyEnableOutcome, string> = {
  enabled: "The proxy is on",
  repaired: "Caddy runs again",
  already_enabled: "The proxy was already on",
  configured: "The proxy is on",
};

export function summary(result: ProxyEnableResult): Summary {
  return { title: TITLES[result.outcome], detail: result.message };
}

/** The address a DNS record for this server points at, when the dashboard knows it: the one set for the server, or the IP address its URL holds. A host name says nothing certain, and a relay server has no URL. */
export function dnsTarget(server: { url: string; publicIp: string | null }): string | null {
  if (server.publicIp !== null) return server.publicIp;
  const host = urlHost(server.url);
  return host !== null && parseIp(host) !== null ? host : null;
}

/** What to do once the proxy is on, in the order to do it. */
export function nextSteps(target: string | null): string[] {
  return [
    "Give a service a domain: open its project, then Routes, then Add a route.",
    target === null ? "Create a DNS record (A, or AAAA for an IPv6 address) for that domain that points at this server's public address." : `Create a DNS record (A, or AAAA for an IPv6 address) for that domain that points at ${target}.`,
    "Wait a minute: the certificate comes by itself once the name reaches this server.",
  ];
}

// --- failures ----------------------------------------------------------------------------------------------------------

/** A request that did not do what was asked: the sentence to show, and the agent's kind of failure when it gave one. */
export interface Failure {
  error: string;
  reason?: ErrorReason;
}

const TOO_OLD = "This server's agent is too old to start the proxy for you. Update the agent, or start Caddy by hand (the docs describe it).";

/**
 * The failure of the request, in the agent's own sentence: it names what is wrong and the one thing to do (the other
 * listener of port 80, the image to pull). What did not come from the agent is put in the dashboard's words.
 */
export function describeFailure(err: unknown): Failure {
  if (err instanceof AgentError) {
    // The route is not there: an agent from before it answers "no such route".
    if (err.status === 404) return { error: TOO_OLD };
    if (err.status === 0) return { error: `The dashboard cannot reach the agent: ${err.message.replace(/^cannot reach the agent: /, "")}` };
    if (err.reason !== undefined) return { error: err.message, reason: err.reason };
    if (err.code === "forbidden") return { error: "This server is read-only here: the dashboard has no deploy secret for it, and enabling the proxy is a signed request." };
    return { error: err.message };
  }
  if (err instanceof Error && err.name === "TimeoutError") return { error: "The agent took too long to answer. Caddy may still be starting: reload this page in a minute, or press the button again." };
  return { error: "Enabling the proxy failed unexpectedly." };
}
