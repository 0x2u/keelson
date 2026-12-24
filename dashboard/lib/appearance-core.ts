// How the dashboard looks in this browser: the accent and the backdrop. The theme (light, dark, system) is next-themes'. Kept in
// cookies, so the server draws the first page right. Pure.

export const ACCENTS = [
  { id: "blue", label: "Blue" },
  { id: "purple", label: "Purple" },
  { id: "pink", label: "Pink" },
  { id: "graphite", label: "Graphite" },
] as const;

export type Accent = (typeof ACCENTS)[number]["id"];

export interface Appearance {
  accent: Accent;
  /** The ribbons behind the page; without them it is a plain colour. */
  backdrop: boolean;
}

export const ACCENT_COOKIE = "keelson_accent";
export const BACKDROP_COOKIE = "keelson_backdrop";

/** What the cookies say; anything unknown is the default. */
export function parseAppearance(accent: string | undefined, backdrop: string | undefined): Appearance {
  return { accent: ACCENTS.find((a) => a.id === accent)?.id ?? "blue", backdrop: backdrop !== "off" };
}
