import { Skeleton } from "@/components/ui/feedback";

/** The Overview while it loads: the headline, the five figures, the applications and the servers beside them. */
export function OverviewSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading the overview" className="space-y-10">
      <div className="space-y-3">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-3 w-52 max-w-full" />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5 [&>*:last-child]:max-md:col-span-2">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-[138px] rounded-xl" />
        ))}
      </div>
      <div className="grid gap-x-6 gap-y-10 xl:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="space-y-3">
          <Skeleton className="h-4 w-28" />
          <div className="grid gap-3 sm:grid-cols-2">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-40 rounded-xl" />
            ))}
          </div>
        </div>
        <div className="space-y-3">
          <Skeleton className="h-4 w-20" />
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-44 rounded-xl" />
          ))}
        </div>
      </div>
    </div>
  );
}
