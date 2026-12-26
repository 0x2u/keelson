import { thingOf, type Thing } from "@/lib/menu-core";

// Where a right click landed, read from the page: the link, the line it is in and the buttons of that line.

export interface LineAction {
  label: string;
  /** The button itself: the menu presses it, so that it does what it does. */
  element: HTMLElement;
  icon: SVGElement | null;
  disabled: boolean;
  danger: boolean;
}

export interface Aim {
  /** What the menu is about; null when neither the pointer nor the page is on one thing. */
  thing: Thing | null;
  /** The address that says so. */
  on: string;
  /** The link under the pointer. */
  link?: string;
  /** The buttons of the line, when the line is not the thing's own (its menu has them already). */
  actions: LineAction[];
  /** The value under the pointer. */
  text?: string;
}

/** What has a menu, or a use of the right click, of its own. */
const NATIVE = 'input:not([type="checkbox"], [type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-sonner-toaster], iframe, video';
const LINE = "[data-thing], tr, li, summary, details";
/** A button that shows, picks or unfolds does nothing by being pressed from elsewhere. */
const NOT_AN_ACTION = '[aria-haspopup="menu"], [aria-haspopup="listbox"], [role="checkbox"], [role="switch"], [role="radio"], [role="tab"], [role="combobox"], [aria-expanded]:not([aria-haspopup="dialog"]), [aria-pressed]';
/** A line with more buttons than this is a section, not a line. */
const MOST_ACTIONS = 6;
const LONGEST_TEXT = 200;

/** The address of a link inside the dashboard; null for one that leaves it, downloads, or moves in the page. */
function addressOf(a: Element): string | null {
  const href = a.getAttribute("href");
  if (href === null || href.startsWith("#") || a.hasAttribute("download")) return null;
  const url = new URL(href, window.location.href);
  return url.origin === window.location.origin && !url.pathname.startsWith("/api/") ? url.pathname + url.search + url.hash : null;
}

/** The address of the thing a line is about: what it says, its own link, else the first link that leads to one. */
function lineAddress(line: HTMLElement): string | undefined {
  if (line.dataset.thing) return line.dataset.thing;
  const links = [...line.querySelectorAll("a[data-row-link]"), ...line.querySelectorAll("a[href]")];
  return links.map(addressOf).find((href) => href !== null && thingOf(href) !== null) ?? undefined;
}

function actionsOf(line: Element): LineAction[] {
  const found: LineAction[] = [];
  for (const element of line.querySelectorAll<HTMLElement>("button, a[data-slot=button]")) {
    // What a line nested in this one has is its own, and what does not show cannot be pressed.
    if (element.parentElement?.closest(LINE) !== line || element.matches(NOT_AN_ACTION) || element.getClientRects().length === 0) continue;
    const label = (element.getAttribute("aria-label") ?? element.textContent ?? "").trim();
    if (label === "") continue;
    found.push({ label, element, icon: element.querySelector("svg"), disabled: element.matches(":disabled, [aria-disabled=true]"), danger: /\bdanger\b|text-danger/.test(element.className) });
  }
  return found.length > MOST_ACTIONS ? [] : found;
}

/** The value under the pointer: what is written as code (an address, an image, a command), with nothing else in it. */
function valueAt(target: Element): string | undefined {
  const el = target.closest("code, .font-mono");
  if (!el || el.querySelector("a, button, input") || el.closest("pre, [role=log]")) return undefined;
  const text = (el.getAttribute("title") ?? el.textContent ?? "").trim();
  return text === "" || text === "—" || text.length > LONGEST_TEXT || text.includes("\n") ? undefined : text;
}

/** Reads what is under a press; null leaves the browser its own menu. A finger has a menu on a line or a link only: elsewhere it selects text. */
export function aimAt(target: Element, owner: string | null, touch: boolean): Aim | null {
  if (target.closest(NATIVE)) return null;
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(target, true)) return null;

  const a = target.closest("a[href]");
  const nearest = target.closest<HTMLElement>(LINE);
  const text = valueAt(target);
  const said = text === undefined ? {} : { text };
  if (a) {
    const link = addressOf(a);
    if (link === null) return null;
    const thing = thingOf(link);
    return { thing, on: link, link, actions: thing === null && nearest ? actionsOf(nearest) : [], ...said };
  }

  const own = nearest ? lineAddress(nearest) : undefined;
  const actions = nearest && own === undefined ? actionsOf(nearest) : [];
  for (let line = nearest; line; line = line.parentElement?.closest<HTMLElement>(LINE) ?? null) {
    const on = lineAddress(line);
    if (on !== undefined) return { thing: thingOf(on), on, actions, ...said };
  }
  if (touch && actions.length === 0) return null;
  const here = window.location.pathname + window.location.search;
  const thing = thingOf(here) ?? (owner === null ? null : { kind: "project" as const, project: owner });
  return { thing, on: here, actions, ...said };
}
