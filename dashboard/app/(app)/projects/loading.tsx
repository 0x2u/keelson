import { Skeleton } from "@/components/ui/feedback";

/** Shaped like the projects page: the title and its action, the search, the table. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading projects" className="space-y-6">
      <div className="flex items-start justify-between gap-4" aria-hidden>
        <div className="space-y-2">
          <Skeleton className="h-6 w-28" />
          <Skeleton className="h-4 w-56" />
        </div>
        <Skeleton className="h-9 w-32 rounded-md" />
      </div>
      <Skeleton className="h-9 w-full max-w-xs rounded-md" />
      <div className="divide-y rounded-xl bg-surface shadow-card" aria-hidden>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="flex h-14 items-center gap-8 px-4">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-4 w-20" />
            <Skeleton className="ml-auto h-4 w-40 max-sm:hidden" />
          </div>
        ))}
      </div>
    </div>
  );
}
