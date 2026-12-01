import "server-only";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { buildIndex, type PaletteIndex } from "@/lib/palette-core";

/**
 * What the command palette searches, for the whole fleet, from the fleet cache: no agent is asked, so it costs nothing to open
 * the palette as often as the operator likes. Behind the dashboard's session only (the route checks it); never the operator API.
 */
export async function paletteIndex(): Promise<PaletteIndex> {
  return buildIndex(await fleetSnapshots());
}
