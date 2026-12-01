import { Skeleton } from "@/components/ui/skeleton";

/** Shaped like the delivery page: title block, the window and scope bar, the table of four measures, then the per-server table. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading the delivery numbers">
      <div className="mb-8 space-y-1.5">
        <Skeleton className="h-8 w-32" />
      </div>
      <div className="space-y-8">
        <div className="flex flex-wrap items-center gap-6">
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-8 w-40" />
        </div>
        <div className="space-y-2">
          <Skeleton className="h-4 w-40" />
          <div className="divide-y border-y">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="flex h-[69px] items-start gap-6 py-3">
                <Skeleton className="h-4 w-44" />
                <Skeleton className="h-4 w-16" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="hidden h-4 flex-1 sm:block" />
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-2">
          <Skeleton className="h-4 w-24" />
          <div className="divide-y border-y">
            {Array.from({ length: 3 }, (_, i) => (
              <div key={i} className="flex h-[41px] items-center gap-6">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-4 w-16" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-4 w-16" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
