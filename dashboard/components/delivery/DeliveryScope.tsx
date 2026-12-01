"use client";

import { useRouter } from "next/navigation";
import { FOCUS_RING } from "@/components/layout";
import { cn } from "@/lib/utils";
import { deliveryHref, type Range, type Scope } from "@/lib/delivery-core";

const selectClass = cn("h-8 max-w-full min-w-0 rounded-md border bg-background px-2 text-sm text-foreground", FOCUS_RING);

/** Narrows the numbers to a project, then to one of its services. Every choice is a URL, so a scoped page can be shared. */
export function DeliveryScope({ range, scope, projects, services }: { range: Range; scope: Scope; projects: string[]; services: string[] }) {
  const router = useRouter();
  const go = (next: Scope) => router.push(deliveryHref(range, next), { scroll: false });
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        Project
        <select className={selectClass} value={scope.project ?? ""} onChange={(e) => go(e.target.value ? { project: e.target.value } : {})}>
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </label>
      {scope.project !== undefined && (
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          Service
          <select className={selectClass} value={scope.service ?? ""} onChange={(e) => go({ project: scope.project, ...(e.target.value ? { service: e.target.value } : {}) })}>
            <option value="">All services</option>
            {services.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
