import { ICONS } from "@/components/ui/icons";

/** The icon of each page of the fleet, by its address. */
export const FLEET_ICONS: Record<string, (typeof ICONS)[keyof typeof ICONS]> = {
  "/": ICONS.overview,
  "/projects": ICONS.project,
  "/servers": ICONS.server,
  "/environments": ICONS.environment,
  "/monitoring": ICONS.monitoring,
  "/activity": ICONS.activity,
  "/delivery": ICONS.delivery,
  "/settings": ICONS.settings,
};
