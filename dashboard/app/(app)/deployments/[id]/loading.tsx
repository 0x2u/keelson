import { Skeleton } from "@/components/ui/skeleton";

/** Shaped like a deployment: the header with its action, the summary, the timeline, the log, the facts. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading deployment">
      <div className="mb-8 flex items-start justify-between gap-4">
        <div className="space-y-2">
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-4 w-40" />
        </div>
        <Skeleton className="h-9 w-24" />
      </div>
      <div className="space-y-8">
        <Skeleton className="h-4 w-full max-w-prose" />
        <div className="space-y-3">
          <Skeleton className="h-4 w-16" />
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-4 w-60" />
          ))}
        </div>
        <div className="space-y-3">
          <Skeleton className="h-4 w-12" />
          <Skeleton className="h-40 rounded-lg" />
        </div>
        <div className="space-y-3">
          <Skeleton className="h-4 w-14" />
          <Skeleton className="h-48 rounded-lg" />
        </div>
      </div>
    </div>
  );
}
