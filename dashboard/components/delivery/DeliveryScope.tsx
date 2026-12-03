"use client";

import { useRouter } from "next/navigation";
import { Select } from "@/components/ui/form";
import { deliveryHref, type Range, type Scope } from "@/lib/delivery-core";

const ALL = "__all__";

/** Narrows the numbers to a project, then to one of its services. Every choice is an address, so a scoped page can be shared. */
export function DeliveryScope({ range, scope, projects, services }: { range: Range; scope: Scope; projects: string[]; services: string[] }) {
  const router = useRouter();
  const go = (next: Scope) => router.push(deliveryHref(range, next), { scroll: false });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Project"
        className="h-8 w-44"
        value={scope.project ?? ALL}
        onValueChange={(v) => go(v === ALL ? {} : { project: v })}
        options={[{ value: ALL, label: "All projects" }, ...projects.map((p) => ({ value: p, label: p }))]}
      />
      {scope.project !== undefined && (
        <Select
          aria-label="Service"
          className="h-8 w-44"
          value={scope.service ?? ALL}
          onValueChange={(v) => go({ project: scope.project, ...(v === ALL ? {} : { service: v }) })}
          options={[{ value: ALL, label: "All services" }, ...services.map((s) => ({ value: s, label: s }))]}
        />
      )}
    </div>
  );
}
