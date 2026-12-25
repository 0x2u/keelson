import { parseDocument } from "yaml";
import type { NotificationsBlock, Read } from "@/lib/notifications-core";

// Reads the `notifications:` section of a server or project file. It is apart from notifications-core.ts, which the forms load in
// the browser, so that the YAML library is not sent there.

const EMPTY_BLOCK: NotificationsBlock = { present: false, has: new Set(), name: null, channels: [], events: null, diskPercent: null, memoryPercent: null, certWarnDays: null, cooldown: null, dashboardUrl: null };

class Unreadable extends Error {}

type Mapping = Record<string, unknown>;

function mapping(v: unknown, what: string): Mapping {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new Unreadable(`${what} is not a mapping`);
  return v as Mapping;
}

function list(v: unknown, what: string): string[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new Unreadable(`${what} is not a list of names`);
  return v;
}

function text(v: unknown, what: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "object") throw new Unreadable(`${what} is not text`);
  return String(v);
}

function whole(v: unknown, what: string): number | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isInteger(v)) throw new Unreadable(`${what} is not a whole number`);
  return v;
}

/**
 * The `notifications:` section of a server or project file, however its YAML is written. What does not have the shape the agent
 * expects is refused with the reason, and the page then says to edit the file, since a guess could lose a channel.
 */
export function readNotifications(content: string): Read<NotificationsBlock> {
  try {
    const doc = parseDocument(content, { merge: true });
    if (doc.errors.length > 0) throw new Unreadable(doc.errors[0].message.split("\n")[0]);
    const file = mapping(doc.toJS(), "the file");
    if (!Object.hasOwn(file, "notifications")) return { ok: true, value: EMPTY_BLOCK };
    const section = mapping(file.notifications, "notifications");
    const thresholds = mapping(section.thresholds, "thresholds");
    return {
      ok: true,
      value: {
        present: true,
        has: new Set([...Object.keys(section), ...Object.keys(thresholds).map((k) => `thresholds.${k}`)]),
        name: text(section.name, "name"),
        channels: list(section.channels, "channels") ?? [],
        events: list(section.events, "events"),
        diskPercent: whole(thresholds.disk_percent, "disk_percent"),
        memoryPercent: whole(thresholds.memory_percent, "memory_percent"),
        certWarnDays: whole(thresholds.cert_warn_days, "cert_warn_days"),
        cooldown: text(section.cooldown, "cooldown"),
        dashboardUrl: text(section.dashboard_url, "dashboard_url"),
      },
    };
  } catch (err) {
    // An alias to nothing is only found while the document becomes values: the library throws a ReferenceError.
    if (!(err instanceof Unreadable) && !(err instanceof ReferenceError)) throw err;
    return { ok: false, error: `The notifications section cannot be read: ${err.message}. Edit the file in the configuration editor.` };
  }
}
