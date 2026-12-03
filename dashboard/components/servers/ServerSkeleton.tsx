import { Skeleton } from "@/components/ui/feedback";
import { cn } from "@/lib/utils";

// The loading shapes of the server pages. The outer element of a loading state is the one polite status with a label; what is
// inside is decorative.

const root = (label: string) => ({ role: "status", "aria-busy": true, "aria-label": label }) as const;

/** A section heading and a card of rows. */
export function SectionSkeleton({ rows = 3, className }: { rows?: number; className?: string }) {
  return (
    <div aria-hidden className={cn("space-y-3", className)}>
      <div className="flex items-end justify-between">
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-4 w-20" />
      </div>
      <div className="divide-y rounded-xl bg-surface shadow-card">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center gap-4 px-5 py-3.5">
            <Skeleton className="h-4 w-48 max-w-[40%]" />
            <Skeleton className="ml-auto h-5 w-16 rounded-full" />
            <Skeleton className="hidden h-4 w-20 sm:block" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Four tiles with a chart under the figure. */
export function TilesSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div aria-hidden className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-3 rounded-xl bg-surface p-4 shadow-card">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-7 w-20" />
          <Skeleton className="h-10 w-full" />
        </div>
      ))}
    </div>
  );
}

/** Three charts side by side, with the section's heading and range switch. */
export function ChartsSkeleton({ charts = 3 }: { charts?: number }) {
  return (
    <div aria-hidden className="space-y-3">
      <div className="flex items-end justify-between">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-8 w-36 rounded-lg" />
      </div>
      <div className={cn("grid gap-4", charts === 3 ? "lg:grid-cols-3" : "lg:grid-cols-2")}>
        {Array.from({ length: charts }, (_, i) => (
          <div key={i} className="space-y-3 rounded-xl bg-surface p-4 shadow-card">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-32 w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** A card with a title and a few fields. */
export function FormCardSkeleton({ fields = 3, className }: { fields?: number; className?: string }) {
  return (
    <div aria-hidden className={cn("rounded-xl bg-surface shadow-card", className)}>
      <div className="space-y-2 px-5 pt-5 pb-4">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-3 w-80 max-w-full" />
      </div>
      <div className="space-y-5 px-5 pb-5">
        {Array.from({ length: fields }, (_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
        ))}
      </div>
      <div className="flex justify-end border-t px-5 py-3">
        <Skeleton className="h-8 w-28 rounded-md" />
      </div>
    </div>
  );
}

/** The head of a page that is not a tab (crumbs, title, a line). */
export function HeaderSkeleton() {
  return (
    <div aria-hidden className="mb-8 space-y-3">
      <Skeleton className="h-3 w-40" />
      <div className="flex items-center gap-4">
        <Skeleton className="size-11 rounded-xl" />
        <div className="space-y-2">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-6 w-56" />
        </div>
      </div>
    </div>
  );
}

/** A server's overview: the resource tiles, its services, the deployments. */
export function OverviewSkeleton() {
  return (
    <div {...root("Loading the server")} className="space-y-10">
      <TilesSkeleton />
      <SectionSkeleton rows={4} />
      <SectionSkeleton rows={3} />
    </div>
  );
}

/** A tab that is a table or two. */
export function TableTabSkeleton({ label, sections = 1, rows = 4 }: { label: string; sections?: number; rows?: number }) {
  return (
    <div {...root(label)} className="space-y-10">
      {Array.from({ length: sections }, (_, i) => (
        <SectionSkeleton key={i} rows={rows} />
      ))}
    </div>
  );
}

/** A page with a header and one wizard card in a column (update, uninstall, add server). */
export function WizardPageSkeleton({ label, fields = 3, hero = false }: { label: string; fields?: number; hero?: boolean }) {
  return (
    <div {...root(label)}>
      <HeaderSkeleton />
      <div className={cn("space-y-6", hero ? "mx-auto max-w-2xl" : "max-w-3xl")}>
        <FormCardSkeleton fields={fields} />
        {hero && <Skeleton aria-hidden className="h-14 w-full rounded-xl" />}
      </div>
    </div>
  );
}
