import Link from "next/link";
import { EnvironmentSwitch, type EnvironmentSwitchItem } from "@/components/projects/EnvironmentSwitch";
import { FOCUS_RING } from "@/components/layout";
import { projectHref } from "@/lib/nav-core";
import { cn } from "@/lib/utils";

export type ServiceTab = "overview" | "configuration";

const TABS: { id: ServiceTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "configuration", label: "Configuration" },
];

/**
 * A tab of a service in an environment: the same query as `serviceHref` (`?env=`), on the tab's own route. `?server=` is kept when
 * the operator chose a server, so the tab and the environment they switch to are the ones they were looking at.
 */
export function serviceTabHref(ref: { project: string; service: string; env: string }, tab: ServiceTab, server?: string): string {
  const enc = encodeURIComponent;
  const base = `${projectHref(ref.project)}/services/${enc(ref.service)}${tab === "configuration" ? "/configuration" : ""}`;
  return `${base}?env=${enc(ref.env)}${server ? `&server=${enc(server)}` : ""}`;
}

/** The tabs of a service, quiet underlined text, and the environment the page is about at the right: both apply to the page below. */
export function ServiceNav({ active, tabs, environments }: { active: ServiceTab; tabs: Record<ServiceTab, string>; environments: EnvironmentSwitchItem[] }) {
  return (
    <div className="mb-8 flex items-end justify-between gap-x-6 border-b">
      <nav aria-label="Service" className="flex min-w-0 gap-5 overflow-x-auto">
        {TABS.map((t) => (
          <Link
            key={t.id}
            href={tabs[t.id]}
            aria-current={t.id === active ? "page" : undefined}
            className={cn("-mb-px rounded-sm border-b-2 py-2 text-sm whitespace-nowrap", FOCUS_RING, t.id === active ? "border-brand font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <EnvironmentSwitch items={environments} />
    </div>
  );
}
