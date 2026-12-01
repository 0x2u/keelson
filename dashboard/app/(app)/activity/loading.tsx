import { Skeleton } from "@/components/ui/skeleton";

/** Shaped like the activity page: title block, the filter bar, then one divided list of events. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading activity">
      <div className="mb-8 space-y-1.5">
        <Skeleton className="h-8 w-28" />
      </div>
      <div className="mb-6 space-y-3">
        <Skeleton className="h-6 w-80 max-w-full" />
        <Skeleton className="h-8 w-full max-w-xl" />
      </div>
      <div className="divide-y rounded-lg border">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="flex h-[58px] items-center gap-4 px-4">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-4 w-48 max-w-full" />
              <Skeleton className="h-4 w-32" />
            </div>
            <Skeleton className="h-4 w-20" />
            <Skeleton className="hidden h-4 w-14 sm:block" />
          </div>
        ))}
      </div>
    </div>
  );
}
