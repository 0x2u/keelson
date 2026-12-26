import type { Availability, ServiceState } from "@/contract/types";
import { formatIncident, formatUptime } from "@/lib/availability-core";
import { withOutages, type SiteOutage } from "@/lib/site-watch-core";
import type { Tone } from "@/lib/status-core";

// A public status page: what the visitors of a site may know of its services without signing in. Pure. Everything that leaves
// here is shown to anyone: a title, a message and labels the operator typed, up or down, and when. Never a server, a
// project, a service's own name, a version or the reason of a failure.

export const MAX_COMPONENTS = 30;
export const MAX_TITLE = 80;
export const MAX_LABEL = 60;
export const MAX_MESSAGE = 1000;
export const HISTORY_DAYS = 30;
/** How many incidents the page lists. */
const SHOWN = 10;
/** The agent answers at most this many incidents (store.MaxIncidents): with as many, there may be older ones it left out. */
const AGENT_INCIDENTS = 50;

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export const isSlug = (v: string): boolean => SLUG.test(v);

/** The public path of a page: all that lib/csp and the proxy know of it. */
export const statusPath = (slug: string): string => `/status/${slug}`;
export const isStatusPath = (pathname: string): boolean => pathname.startsWith("/status/") && isSlug(pathname.slice("/status/".length));

/** What an address starts from: the title, in what an address may hold. */
export const slugOf = (title: string): string =>
  title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 48)
    .replace(/^-+|-+$/g, "");

/** A service on the page: where it runs (kept here) and what visitors call it (shown). */
export interface StatusComponent {
  server: string;
  project: string;
  service: string;
  env: string;
  label: string;
}

export interface StatusPage {
  slug: string;
  title: string;
  message: string;
  components: StatusComponent[];
}

export type StatusPageProblems = Partial<Record<"slug" | "title" | "message" | "components", string>>;

export const componentKey = (c: Pick<StatusComponent, "server" | "project" | "service" | "env">): string => [c.server, c.project, c.service, c.env].join("/");

/** The page as it is stored: trimmed, or what is wrong with it. */
export function checkStatusPage(page: StatusPage): { page: StatusPage; problems?: undefined } | { page?: undefined; problems: StatusPageProblems } {
  const out: StatusPage = { slug: page.slug.trim(), title: page.title.trim(), message: page.message.trim(), components: page.components.map((c) => ({ server: c.server, project: c.project, service: c.service, env: c.env, label: c.label.trim() })) };
  const problems: StatusPageProblems = {};
  if (out.title === "" || out.title.length > MAX_TITLE) problems.title = `Give the page a title, up to ${MAX_TITLE} characters.`;
  if (!isSlug(out.slug)) problems.slug = "Lowercase letters, digits and dashes, up to 64 characters.";
  if (out.message.length > MAX_MESSAGE) problems.message = `Up to ${MAX_MESSAGE} characters.`;
  if (out.components.length === 0) problems.components = "Choose at least one service.";
  else if (out.components.length > MAX_COMPONENTS) problems.components = `Up to ${MAX_COMPONENTS} services.`;
  else if (out.components.some((c) => c.label === "" || c.label.length > MAX_LABEL)) problems.components = `Give each service a public name, up to ${MAX_LABEL} characters.`;
  else if (new Set(out.components.map(componentKey)).size !== out.components.length) problems.components = "A service is chosen twice.";
  return Object.keys(problems).length > 0 ? { problems } : { page: out };
}

/** What is known of a service: its month, and whether the server answered just now. */
export interface ComponentReading {
  label: string;
  /** What the agent says of it now. */
  state?: ServiceState;
  /** Absent when it was never read. */
  availability?: Availability;
  /** When visitors did not get it although it ran. */
  outages?: readonly SiteOutage[];
  /** The server answered this time: what it said last is its past, not its state. */
  fresh: boolean;
}

export type ComponentState = "up" | "down" | "unknown";

export interface PublicDay {
  /** YYYY-MM-DD, UTC. */
  date: string;
  /** Seconds down that day; null when nobody watched. */
  down: number | null;
}

export interface PublicComponent {
  label: string;
  state: ComponentState;
  /** "99.95%" over what was recorded of the last 30 days. */
  uptime: string | null;
  days: PublicDay[];
}

export interface PublicIncident {
  label: string;
  start: string;
  /** Null while it lasts. */
  end: string | null;
  length: string;
}

export interface PublicStatus {
  title: string;
  message: string;
  overall: { tone: Tone; label: string };
  components: PublicComponent[];
  incidents: PublicIncident[];
  /** When the servers were asked. */
  checkedAt: string;
}

const DAY_MS = 86_400_000;

/** The last 30 days in UTC, today last, with the seconds down in each. */
export function daysOf(a: Availability | undefined, now: number): PublicDay[] {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const watched = a?.since ? Date.parse(a.since) : Infinity;
  // With a full list the days before its oldest incident are not known to be good.
  const listed = a && a.incidents.length >= AGENT_INCIDENTS ? Date.parse(a.incidents[a.incidents.length - 1].start) : -Infinity;
  const from = Math.max(watched, listed);
  return Array.from({ length: HISTORY_DAYS }, (_, i) => {
    const start = today - (HISTORY_DAYS - 1 - i) * DAY_MS;
    const end = Math.min(start + DAY_MS, now);
    const date = new Date(start).toISOString().slice(0, 10);
    if (!a || end <= from) return { date, down: null };
    let down = 0;
    for (const incident of a.incidents) down += Math.max(0, Math.min(end, incident.end === null ? now : Date.parse(incident.end)) - Math.max(start, Date.parse(incident.start)));
    return { date, down: Math.round(down / 1000) };
  });
}

function overall(states: ComponentState[]): PublicStatus["overall"] {
  const down = states.filter((s) => s === "down").length;
  if (down === states.length) return { tone: "danger", label: states.length === 1 ? "Down" : "Everything is down" };
  if (down > 0) return { tone: "danger", label: down === 1 ? "One service is down" : `${down} services are down` };
  if (states.includes("unknown")) return { tone: "warning", label: "Some of the status is not known right now" };
  return { tone: "success", label: "Everything works" };
}

/**
 * Up or down, for a visitor. The record of the agent decides (three failed checks in a row, so a deployment does not show),
 * except for what it does not watch: a service that was stopped keeps "up" as its last word, and is not.
 */
function stateOf({ availability: a, state, fresh }: ComponentReading): ComponentState {
  if (!fresh) return "unknown";
  if (state === "stopped" || state === "blocked") return "down";
  if (state === "unknown" || !a?.since) return "unknown";
  return a.incidents.some((i) => i.end === null) ? "down" : "up";
}

/** What visitors see. */
export function publicStatus(page: Pick<StatusPage, "title" | "message">, asked: readonly ComponentReading[], now: number): PublicStatus {
  const readings = asked.map((r) => (r.availability && r.outages ? { ...r, availability: withOutages(r.availability, r.outages, now) } : r));
  const components = readings.map((r): PublicComponent => {
    const a = r.availability;
    return { label: r.label, state: stateOf(r), uptime: a && a.uptime_percent !== null ? formatUptime(a.uptime_percent, a.down_seconds) : null, days: daysOf(a, now) };
  });
  const incidents = readings
    .flatMap(({ label, availability }) => (availability?.incidents ?? []).map((i) => ({ label, start: i.start, end: i.end, length: formatIncident(i.duration_seconds) })))
    .sort((a, b) => Date.parse(b.start) - Date.parse(a.start))
    .slice(0, SHOWN);
  return { title: page.title, message: page.message, overall: overall(components.map((c) => c.state)), components, incidents, checkedAt: new Date(now).toISOString() };
}

/** The colour of a day: nothing down, a little (under 1% of it), more. */
export const dayTone = (d: PublicDay): Tone => (d.down === null ? "muted" : d.down === 0 ? "success" : d.down < 864 ? "warning" : "danger");
