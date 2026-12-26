// The sub-navigation of Settings: the dashboard's own pages. Pure, so the active tab and the links are tested without a render.

export type SettingsTabId = "overview" | "appearance" | "security" | "accounts" | "api-tokens" | "connections" | "integrations" | "notifications" | "status-pages" | "retention" | "capabilities" | "backup" | "address";

export interface SettingsTab {
  id: SettingsTabId;
  label: string;
  href: string;
}

export const SETTINGS_TABS: readonly SettingsTab[] = [
  { id: "overview", label: "Overview", href: "/settings" },
  { id: "appearance", label: "Appearance", href: "/settings/appearance" },
  { id: "security", label: "Security", href: "/settings/security" },
  { id: "accounts", label: "Accounts", href: "/settings/accounts" },
  { id: "api-tokens", label: "API tokens", href: "/settings/api-tokens" },
  { id: "connections", label: "Connections", href: "/settings/connections" },
  { id: "integrations", label: "Integrations", href: "/settings/integrations" },
  { id: "notifications", label: "Notifications", href: "/settings/notifications" },
  { id: "status-pages", label: "Status pages", href: "/settings/status-pages" },
  { id: "retention", label: "Retention", href: "/settings/retention" },
  { id: "capabilities", label: "Capabilities", href: "/settings/capabilities" },
  { id: "address", label: "Address", href: "/settings/address" },
  { id: "backup", label: "Backup", href: "/settings/backup" },
];

/** The tab a path belongs to (its sub-pages count), or null outside Settings. */
export function activeSettingsTab(pathname: string): SettingsTabId | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (path === "/settings") return "overview";
  for (const tab of SETTINGS_TABS) {
    if (tab.id !== "overview" && (path === tab.href || path.startsWith(`${tab.href}/`))) return tab.id;
  }
  return null;
}
