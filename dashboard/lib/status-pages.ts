import "server-only";
import type { DatabaseSync } from "node:sqlite";
import type { Availability, ServiceState } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { db } from "@/lib/db";
import { clientOf } from "@/lib/project-data";
import { siteOutages } from "@/lib/site-watch";
import { publicStatus, type ComponentReading, type PublicStatus, type StatusComponent, type StatusPage } from "@/lib/status-page-core";

// The status pages of this dashboard: what they show is kept here, and what they say is asked of the agents.

interface Row {
  slug: string;
  title: string;
  message: string;
  components: string;
}

const pageOf = (r: Row): StatusPage => ({ slug: r.slug, title: r.title, message: r.message, components: JSON.parse(r.components) as StatusComponent[] });

export const listStatusPages = (database: DatabaseSync = db()): StatusPage[] => (database.prepare("SELECT slug, title, message, components FROM status_pages ORDER BY title, slug").all() as unknown as Row[]).map(pageOf);

export function getStatusPage(slug: string, database: DatabaseSync = db()): StatusPage | undefined {
  const row = database.prepare("SELECT slug, title, message, components FROM status_pages WHERE slug = ?").get(slug) as unknown as Row | undefined;
  return row && pageOf(row);
}

/** Writes a page; `previous` is the address it had, when it changes. False when another page has the new address. */
export function saveStatusPage(page: StatusPage, previous: string | null, now: number, database: DatabaseSync = db()): boolean {
  if (page.slug !== previous && getStatusPage(page.slug, database)) return false;
  database.exec("BEGIN IMMEDIATE");
  try {
    if (previous !== null) database.prepare("DELETE FROM status_pages WHERE slug = ?").run(previous);
    database.prepare("INSERT INTO status_pages (slug, title, message, components, updated_at) VALUES (?, ?, ?, ?, ?)").run(page.slug, page.title, page.message, JSON.stringify(page.components), now);
    database.exec("COMMIT");
  } catch (err) {
    database.exec("ROLLBACK");
    throw err;
  }
  readings.delete(page.slug);
  if (previous !== null) readings.delete(previous);
  return true;
}

export function deleteStatusPage(slug: string, database: DatabaseSync = db()): boolean {
  readings.delete(slug);
  return database.prepare("DELETE FROM status_pages WHERE slug = ?").run(slug).changes > 0;
}

/** How long an answer serves: however many visitors a page has, its servers are asked once in this time. */
const FRESH_MS = 60_000;

interface Reading {
  at: number;
  components: ComponentReading[];
}

/** What the agents last said, by page. Only pages that exist have one, so visitors cannot make it grow. */
const readings = new Map<string, { last?: Reading; pending?: Promise<Reading> }>();

type Ask = (c: StatusComponent) => Promise<{ state: ServiceState; availability: Availability }>;

async function askAgent(c: StatusComponent): ReturnType<Ask> {
  const client = clientOf(c.server);
  if (!client) throw new Error("no such server");
  const params = { ref: refKey(c) };
  const [service, availability] = await Promise.all([client.get("GET /v2/services/{ref}", { params }), client.get("GET /v2/services/{ref}/availability", { params, query: { range: "30d" } })]);
  return { state: service.state, availability };
}

/** A server that does not answer leaves the past it told before, marked as such: the page goes on, and says it does not know. */
async function read(page: StatusPage, before: Reading | undefined, ask: Ask, now: number): Promise<Reading> {
  const components = await Promise.all(
    page.components.map(async (c, i): Promise<ComponentReading> => {
      try {
        return { label: c.label, ...(await ask(c)), fresh: true };
      } catch {
        return { label: c.label, availability: before?.components[i]?.availability, fresh: false };
      }
    }),
  );
  return { at: now, components };
}

/** What a page says now, or undefined when there is none at this address. */
export async function loadPublicStatus(slug: string, { now = Date.now, ask = askAgent, database = db() }: { now?: () => number; ask?: Ask; database?: DatabaseSync } = {}): Promise<PublicStatus | undefined> {
  const page = getStatusPage(slug, database);
  if (!page) return undefined;
  const entry = readings.get(slug) ?? {};
  readings.set(slug, entry);
  let reading = entry.last;
  if (!reading || now() - reading.at >= FRESH_MS) {
    entry.pending ??= read(page, entry.last, ask, now()).finally(() => {
      entry.pending = undefined;
    });
    reading = entry.last = await entry.pending;
  }
  return publicStatus(page, reading.components.map((r, i) => (page.components[i] ? { ...r, outages: siteOutages(page.components[i].server, page.components[i], database) } : r)), reading.at);
}
