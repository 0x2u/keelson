import type { ImageScan, ImageScans, Op, Vulnerability } from "@/contract/types";
import { serverTabHref } from "@/lib/nav-core";
import { IMAGE_SCANS, type StatusView } from "@/lib/status-core";

// The known vulnerabilities of the images a server runs. Pure: the page reads the agent, this decides what it says.

/** Which findings of an image are listed: those an update fixes (what there is to do), the serious ones, or all. */
export type FindingsView = "fix" | "serious" | "all";

export const FINDINGS_VIEWS: { id: FindingsView; label: string }[] = [
  { id: "fix", label: "With a fix" },
  { id: "serious", label: "Critical and high" },
  { id: "all", label: "All" },
];

/** Rows shown at once: the worst come first, and nobody reads the five-hundredth. */
export const FINDINGS_SHOWN = 300;

export interface ImageSelection {
  id?: string;
  view: FindingsView;
}

type Query = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) ?? "";

export function parseImageSelection(query: Query): ImageSelection {
  const id = first(query.image);
  const view = first(query.show);
  return { ...(/^[0-9a-f]{64}$/.test(id) ? { id } : {}), view: FINDINGS_VIEWS.find((v) => v.id === view)?.id ?? "fix" };
}

export function imageHref(serverId: string, s: ImageSelection): string {
  const query = new URLSearchParams();
  if (s.id) query.set("image", s.id);
  if (s.id && s.view !== "fix") query.set("show", s.view);
  const text = query.toString();
  return `${serverTabHref(serverId, "images")}${text ? `?${text}` : ""}`;
}

/** What the scan of an image asks for. Counts from before a scan that failed still count: what they say has not been undone. */
export function imageStatus(scan: ImageScan): StatusView {
  if (scan.scanned_at && scan.fixable.critical > 0) return IMAGE_SCANS.update;
  if (scan.error) return IMAGE_SCANS.failed;
  if (!scan.scanned_at) return IMAGE_SCANS.waiting;
  return scan.found.critical > 0 ? IMAGE_SCANS.unfixed : IMAGE_SCANS.ok;
}

/** The short digest of an image that has lost its tag (it moved to a newer image): the engine then names it by its whole digest. */
export function untaggedDigest(image: string): string | undefined {
  return /^sha256:([0-9a-f]{12})[0-9a-f]{52}$/.exec(image)?.[1];
}

/** The images to update first, then the ones with the most critical and high vulnerabilities, then by name. */
export function sortedImages(items: readonly ImageScan[]): ImageScan[] {
  return [...items].sort((a, b) => b.fixable.critical - a.fixable.critical || b.found.critical - a.found.critical || b.fixable.high - a.fixable.high || b.found.high - a.found.high || a.image.localeCompare(b.image));
}

export function viewFindings(items: readonly Vulnerability[], view: FindingsView): Vulnerability[] {
  if (view === "all") return [...items];
  return items.filter((v) => (view === "fix" ? !!v.fixed : v.severity === "critical" || v.severity === "high"));
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** What the table of findings holds, out of what the image has. */
export function findingsSummary(matching: number, view: FindingsView, truncated: boolean): string {
  const what = { fix: " that an update fixes", serious: ", critical or high", all: "" }[view];
  const total = `${count(matching, "known vulnerability", "known vulnerabilities")}${what}`;
  const shown = matching > FINDINGS_SHOWN ? `, the worst ${FINDINGS_SHOWN} shown` : "";
  return `${total}${shown}${truncated ? ". The image has more: the agent keeps the worst 2,000" : ""}.`;
}

/** An address the scanner gave, only when it is one a link may open: it comes from a database, not from us. */
export function findingHref(v: Vulnerability): string | undefined {
  return v.url && /^https:\/\/[^\s]+$/.test(v.url) ? v.url : undefined;
}

/** A 404 is an agent from before the scan: the server is known, or the page would not be here. */
export function imagesProblem(status: number | undefined, message: string): { title: string; text: string } {
  if (status === 404) return { title: "This agent does not scan images yet", text: "Update the agent of this server to look for known vulnerabilities in the images it runs." };
  return { title: "The images could not be read", text: message };
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/** How often, from a number of seconds. */
export function everyText(seconds: number): string {
  const hours = Math.round(seconds / 3600);
  if (hours % 24 === 0) return hours === 24 ? "every day" : `every ${plural(hours / 24, "day")}`;
  return hours === 1 ? "every hour" : `every ${plural(hours, "hour")}`;
}

/** Under the title: how often, with what. */
export function scansDescription(s: ImageScans): string {
  return `The images of the containers that run here, scanned with ${s.scanner} when they are first seen and then ${everyText(s.every_seconds)}. Java archives are not looked into.`;
}

/** The edit of the server's file that turns the scan on, or off. */
export function imageScanOps(on: boolean): Op[] {
  return on ? [{ op: "set", path: ["platform", "image_scan", "every"], value: "24h" }] : [{ op: "delete", path: ["platform", "image_scan"] }];
}
