import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/feedback";

// The shapes of the jobs and databases pages while they load: a header, a row of figures, then the table or the sections.

export function HeaderSkeleton({ crumbs = false }: { crumbs?: boolean }) {
  return (
    <div className="mb-8 space-y-3" aria-hidden>
      {crumbs && <Skeleton className="h-3.5 w-56" />}
      <div className="flex items-center gap-4">
        <Skeleton className="size-11 rounded-xl" />
        <div className="space-y-2">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-6 w-64 max-w-[60vw]" />
          <Skeleton className="h-3.5 w-80 max-w-[70vw]" />
        </div>
      </div>
    </div>
  );
}

export function StatsSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className="h-[92px] rounded-xl" />
      ))}
    </div>
  );
}

export function TableSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <Card className="overflow-hidden" aria-hidden>
      <div className="flex h-9 items-center gap-8 border-b px-5">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-3 w-12" />
        <Skeleton className="hidden h-3 w-20 md:block" />
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-16 items-center gap-6 border-b px-5 last:border-0">
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-48 max-w-full" />
            <Skeleton className="h-3 w-28" />
          </div>
          <Skeleton className="hidden h-5 w-28 rounded-full sm:block" />
          <Skeleton className="hidden h-4 w-36 md:block" />
          <Skeleton className="h-7 w-20 rounded-md" />
        </div>
      ))}
    </Card>
  );
}

/** The page of a list (jobs, databases) loading. */
export function ListPageSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label}>
      <HeaderSkeleton />
      <div className="space-y-10">
        <StatsSkeleton />
        <div className="space-y-3">
          <Skeleton className="h-4 w-24" />
          <TableSkeleton />
        </div>
      </div>
    </div>
  );
}

/** The page of one job or one database loading. */
export function DetailPageSkeleton({ label, sections = 2 }: { label: string; sections?: number }) {
  return (
    <div role="status" aria-busy="true" aria-label={label}>
      <HeaderSkeleton crumbs />
      <div className="space-y-10">
        <StatsSkeleton />
        {Array.from({ length: sections }, (_, i) => (
          <div key={i} className="space-y-3">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-44 rounded-xl" />
          </div>
        ))}
      </div>
    </div>
  );
}
