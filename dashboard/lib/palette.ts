import "server-only";
import { buildIndex, type PaletteIndex } from "@/lib/palette-core";
import { visibleSnapshots } from "@/lib/visible";

/**
 * What the command palette searches, for the whole fleet, from the fleet cache: no agent is asked, so it costs nothing to open
 * the palette as often as the operator likes. Behind the dashboard's session only (the route checks it); never the operator API.
 */
export async function paletteIndex(): Promise<PaletteIndex> {
  return buildIndex(await visibleSnapshots());
}
