import type { Role } from "@/lib/accounts-core";

/** What the navigation knows of who is signed in. */
export interface Reach {
  role: Role;
  /** Held to some projects. */
  limited: boolean;
}

/** The settings that are one's own: the rest is the dashboard's, and an admin's. */
const OWN_SETTINGS: readonly string[] = ["/settings/appearance", "/settings/security"];
const ADMIN_PAGE = /^\/(projects\/new|servers\/new|servers\/[^/]+\/(config|settings|update|uninstall))$/;
/** A job or a database has a page under its server, open to who has its project. */
const THING_ON_SERVER = /^\/servers\/[^/]+\/(jobs|databases)\/[^/]+$/;

/** Whether a link leads somewhere for this account, so that the navigation offers no page that answers "not available". The pages decide for themselves (requireSession). */
export function reachable(access: Reach, href: string): boolean {
  if (access.role === "admin" && !access.limited) return true;
  const path = href.split(/[?#]/, 1)[0];
  if (access.limited && (path === "/" || path === "/delivery" || path === "/servers" || (path.startsWith("/servers/") && !THING_ON_SERVER.test(path)))) return false;
  if (access.role === "admin") return true;
  if (path === "/settings" || path.startsWith("/settings/")) return OWN_SETTINGS.includes(path);
  return !ADMIN_PAGE.test(path);
}
