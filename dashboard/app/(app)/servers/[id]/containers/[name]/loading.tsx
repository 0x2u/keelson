import { Skeleton } from "@/components/ui/feedback";

/** Shaped like a container's page: crumbs, the header with its controls, the serving card, the live tiles and the log. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading container">
      <div aria-hidden>
        <Skeleton className="mb-4 h-3.5 w-64" />
        <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4">
            <Skeleton className="size-11 rounded-xl" />
            <div className="space-y-2">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-7 w-56" />
              <Skeleton className="h-3.5 w-80 max-w-[60vw]" />
            </div>
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-9 w-24 rounded-md" />
            <Skeleton className="h-9 w-20 rounded-md" />
          </div>
        </div>
        <div className="space-y-10">
          <Skeleton className="h-14 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-36 rounded-xl" />
              ))}
            </div>
            <Skeleton className="h-96 rounded-xl" />
          </div>
        </div>
      </div>
    </div>
  );
}
