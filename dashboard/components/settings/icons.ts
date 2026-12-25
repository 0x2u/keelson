import { BlocksIcon, DatabaseBackupIcon, GlobeIcon, LayoutGridIcon, ListChecksIcon, PaletteIcon, TimerResetIcon, UsersIcon, type LucideIcon } from "lucide-react";
import { ICONS } from "@/components/ui/icons";
import type { SettingsTabId } from "@/lib/settings-nav-core";

/** The icon of each page of Settings. */
export const SETTINGS_ICONS: Record<SettingsTabId, LucideIcon> = {
  overview: LayoutGridIcon,
  appearance: PaletteIcon,
  security: ICONS.security,
  accounts: UsersIcon,
  "api-tokens": ICONS.secret,
  connections: ICONS.connection,
  integrations: BlocksIcon,
  notifications: ICONS.notification,
  "status-pages": ICONS.activity,
  retention: TimerResetIcon,
  capabilities: ListChecksIcon,
  address: GlobeIcon,
  backup: DatabaseBackupIcon,
};
