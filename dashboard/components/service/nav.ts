import type { ServiceKind } from "@/contract/types";
import { ICONS } from "@/components/ui/icons";
import { projectHref } from "@/lib/nav-core";

export type ServiceTab = "overview" | "configuration";

/**
 * A tab of a service in an environment: the same query as `serviceHref` (`?env=`), on the tab's own route. `?server=` is kept when
 * the operator chose a server, so the tab and the environment they switch to are the ones they were looking at.
 */
export function serviceTabHref(ref: { project: string; service: string; env: string }, tab: ServiceTab, server?: string): string {
  const enc = encodeURIComponent;
  const base = `${projectHref(ref.project)}/services/${enc(ref.service)}${tab === "configuration" ? "/configuration" : ""}`;
  return `${base}?env=${enc(ref.env)}${server ? `&server=${enc(server)}` : ""}`;
}

/** The icon of a kind of service, the same in the header and in the lists. */
export const KIND_ICONS: Record<ServiceKind, (typeof ICONS)[keyof typeof ICONS]> = {
  container: ICONS.container,
  database: ICONS.database,
  job: ICONS.job,
  static: ICONS.domain,
  files: ICONS.disk,
};
