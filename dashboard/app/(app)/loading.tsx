import { Skeleton } from "@/components/ui/skeleton";

/** Shaped like Home: the title, the matrix as hairline rows, then a short list of recent events. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading">
      <div className="mb-8 space-y-1.5">
        <Skeleton className="h-8 w-28" />
      </div>
      <div className="space-y-10">
        <div className="divide-y border-y">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="flex h-[49px] items-center gap-6">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-4 w-32 max-w-full flex-1" />
              <Skeleton className="hidden h-4 w-32 flex-1 md:block" />
            </div>
          ))}
        </div>
        <div className="space-y-3">
          <Skeleton className="h-4 w-32" />
          <div className="divide-y border-y">
            {Array.from({ length: 3 }, (_, i) => (
              <div key={i} className="flex h-[37px] items-center gap-6">
                <Skeleton className="h-4 w-40 max-w-full flex-1" />
                <Skeleton className="h-4 w-16" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
