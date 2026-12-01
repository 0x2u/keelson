import Link from "next/link";
import { INLINE_LINK } from "@/components/layout";
import { RelativeTime } from "@/components/relative-time";
import { StatusBadge } from "@/components/status";
import { shortRef } from "@/lib/format";
import type { RailItem } from "@/lib/service-view-core";

/** The deployments of the service (the page shows none of this section when there are none), newest first, one line each: what it put in service, how it ended, who asked, when, and which one serves now. */
export function DeploymentRail({ items }: { items: RailItem[] }) {
  return (
    <ol className="divide-y border-y" aria-label="Deployments, newest first">
      {items.map((d) => (
        <li key={d.id} data-serving={d.serving} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-sm">
          <Link href={d.href} className={`${INLINE_LINK} w-28 font-mono text-xs`}>
            {shortRef(d.version)}
          </Link>
          <StatusBadge view={d.view} />
          {d.serving && <span className="text-xs text-muted-foreground">Serving now</span>}
          <span className="text-xs text-muted-foreground sm:ml-auto">
            {d.trigger}
            {d.actor ? ` · ${d.actor}` : ""}
            {d.took ? ` · took ${d.took}` : ""} · <RelativeTime at={d.at} />
          </span>
        </li>
      ))}
    </ol>
  );
}
