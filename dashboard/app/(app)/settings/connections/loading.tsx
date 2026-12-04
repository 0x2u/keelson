import { Skeleton } from "@/components/ui/feedback";

/** Shaped like the page: the heading with its action, the filter bar, then a grid of connection cards. */
export default function Loading() {
  return (
    <div aria-busy aria-label="Loading connections" className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <Skeleton className="size-11 rounded-xl" />
          <div className="space-y-2">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-6 w-44" />
            <Skeleton className="h-3.5 w-80 max-w-[60vw]" />
          </div>
        </div>
        <Skeleton className="h-9 w-36 rounded-md" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {[14, 20, 18, 16].map((w, i) => (
          <Skeleton key={i} className="h-7 rounded-full" style={{ width: `${w * 4}px` }} />
        ))}
        <Skeleton className="ml-auto h-9 w-64 rounded-lg" />
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-60 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
